// سيرفر قعدة صحاب على Cloudflare Workers + Durable Objects (خطة مجانية،
// من غير فيزا). كل أوضة ليها Durable Object لوحدها بكودها، وهو relay بس:
// الهوست (الأدمن) هو المرجع وبيشغّل محرك اللعبة من متصفحه، والسيرفر
// بيمرر الرسايل وبيبلغ عن الحضور والانقطاع. GET / للـ health check.
//
// العميل بيتصل WebSocket على نفس العنوان مع كود الأوضة في اللينك
// (?room=CODE) عشان الـ Worker يعرف يوديه لأنهي Durable Object،
// وبعدين نفس بروتوكول الرسايل القديم بالظبط (أول رسالة join...).
//
// بنستخدم WebSocket Hibernation API: الـ DO يقدر ينام والوصلات مفتوحة،
// وحالة كل وصلة محفوظة في الـ attachment بتاعها فبنعيد بناء الأوضة منها
// لما يصحى. الأوضة الفاضية تمامًا بتتنضف بـ alarm بعد مهلة.
import {
  JOIN_DEADLINE_MS, MAX_MESSAGE_BYTES, ROOM_GRACE_MS,
  isCurrentPeer, normalizeCode, notifyGuestsHostPresence,
  notifyHostPresence, parseJoin, parseRelay, planJoin,
  relayGuest, relayHost,
} from "./relay.js";

const send = (socket, obj) => {
  try { socket.send(JSON.stringify(obj)); } catch { /* وصلة واقعة، قفلها هيبلغ */ }
};
const closeQuiet = (socket, code, reason) => {
  try { socket.close(code, reason); } catch { /* خلاص */ }
};

// كود الأوضة من اللينك: ?room=CODE أو /room/CODE
function codeFromUrl(url) {
  const fromQuery = normalizeCode(url.searchParams.get("room"));
  if (fromQuery.length >= 4) return fromQuery;
  const m = url.pathname.match(/^\/room\/([A-Za-z0-9-]+)\/?$/);
  const fromPath = m ? normalizeCode(m[1]) : "";
  return fromPath.length >= 4 ? fromPath : "";
}

export class Room {
  constructor(state) {
    this.state = state;
    this.code = null;
    // كود الأوضة محفوظ عشان بعد النوم والصحيان نعرف إحنا أوضة مين
    this.state.blockConcurrencyWhile(async () => {
      this.code = (await this.state.storage.get("code")) ?? null;
    });
  }

  // الوصلات الحالية وحالتها من الـ attachments (بتعيش مع الـ Hibernation)
  peers() {
    return this.state.getWebSockets().map((socket) => {
      const att = socket.deserializeAttachment() ?? {};
      return {
        socket,
        role: att.role ?? null,
        key: att.key ?? "",
        seq: att.seq ?? 0,
        connectedAt: att.connectedAt ?? 0,
        goneNotified: !!att.goneNotified,
      };
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const code = codeFromUrl(url);
    if (!code) return new Response("لازم كود أوضة", { status: 400 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("OK — qadat-sohab relay شغال", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    await this.state.blockConcurrencyWhile(async () => {
      if (this.code !== code) {
        this.code = code;
        await this.state.storage.put("code", code);
      }
      const seq = ((await this.state.storage.get("seq")) ?? 0) + 1;
      await this.state.storage.put("seq", seq);
      this.state.acceptWebSocket(server);
      server.serializeAttachment({
        role: null, key: "", seq, connectedAt: Date.now(), goneNotified: false,
      });
    });
    await this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, message) {
    if (typeof message !== "string") return;
    if (message.length > MAX_MESSAGE_BYTES) { closeQuiet(socket, 4005, "too big"); return; }
    const att = socket.deserializeAttachment() ?? {};

    if (!att.role) {
      // أول رسالة لازم تكون join، وبكود نفس الأوضة دي
      const join = parseJoin(message);
      if (!join || join.code !== this.code) {
        send(socket, { t: "error", reason: "رسالة دخول غلط" });
        closeQuiet(socket, 4002, "bad join");
        return;
      }
      const plan = planJoin(this.peers(), join, socket);
      if (plan.error) {
        send(socket, { t: "error", reason: plan.error });
        closeQuiet(socket, 4003, "room full");
        return;
      }
      socket.serializeAttachment({ ...att, role: join.role, key: join.key });
      // نفس الشخص رجع (ريفريش/إعادة اتصال): اقفل وصلة القديمة،
      // وقفلها مش هيتحسب انقطاع عشان في وصلة أجدد منه (isCurrentPeer)
      for (const old of plan.replaced) closeQuiet(old.socket, 4004, "replaced");
      send(socket, {
        t: "joined", role: join.role, code: join.code, hostPresent: plan.hostPresent,
      });
      const peers = this.peers();
      if (join.role === "host") notifyGuestsHostPresence(peers, true);
      else notifyHostPresence(peers, join.key, true);
      return;
    }

    const relay = parseRelay(message, att.role);
    if (!relay) return; // رسالة غريبة أو باتجاه غلط: تجاهل
    const peers = this.peers();
    if (relay.kind === "guest") relayGuest(peers, att.key, relay.msg);
    else relayHost(peers, relay.to, relay.msg);
  }

  async webSocketClose(socket) { await this.onGone(socket); }
  async webSocketError(socket) { await this.onGone(socket); }

  async onGone(socket) {
    const att = socket.deserializeAttachment() ?? {};
    if (att.role && !att.goneNotified) {
      const peers = this.peers();
      const me = peers.find((p) => p.socket === socket)
        ?? { socket, role: att.role, key: att.key, seq: att.seq ?? 0 };
      // قفل وصلة قديمة بعد ما صاحبها رجع بوصلة جديدة مش انقطاع
      if (isCurrentPeer(peers, me)) {
        try { socket.serializeAttachment({ ...att, goneNotified: true }); } catch { /* خلاص */ }
        const rest = peers.filter((p) => p.socket !== socket);
        if (att.role === "host") notifyGuestsHostPresence(rest, false);
        else notifyHostPresence(rest, att.key, false);
      }
    }
    await this.scheduleAlarm();
  }

  // alarm واحد لأقرب معاد جاي: قفل وصلة مبعتتش join في المهلة،
  // أو تنضيف أوضة فاضية تمامًا بعد مهلة الريفريش.
  async scheduleAlarm() {
    const peers = this.peers();
    const now = Date.now();
    let at = null;
    for (const p of peers) {
      if (!p.role) {
        const deadline = (p.connectedAt || now) + JOIN_DEADLINE_MS;
        at = at === null ? deadline : Math.min(at, deadline);
      }
    }
    if (peers.length === 0) at = now + ROOM_GRACE_MS;
    if (at === null) return;
    const existing = await this.state.storage.getAlarm();
    if (existing === null || at < existing) await this.state.storage.setAlarm(at);
  }

  async alarm() {
    const now = Date.now();
    const peers = this.peers();
    for (const p of peers) {
      if (!p.role && now - (p.connectedAt || now) >= JOIN_DEADLINE_MS) {
        closeQuiet(p.socket, 4001, "join timeout");
      }
    }
    // أوضة فاضية تمامًا: نضّف التخزين وسيب الـ DO يموت على مهله.
    // (أوضة فيها ضيوف والهوست بيعمل ريفريش مبتتنضفش.)
    if (this.state.getWebSockets().length === 0) {
      await this.state.storage.deleteAll();
      this.code = null;
      return;
    }
    await this.scheduleAlarm();
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade") === "websocket") {
      const code = codeFromUrl(url);
      if (!code) return new Response("لازم كود أوضة", { status: 400 });
      const id = env.ROOMS.idFromName(code);
      return env.ROOMS.get(id).fetch(request);
    }
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/healthz")) {
      return new Response("OK — qadat-sohab relay شغال", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("مش هنا", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  },
};
