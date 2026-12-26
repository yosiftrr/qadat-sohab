import { SERVER_URL } from "../config";
import { normalizeCode, type ClientMessage, type HostMessage } from "./room";

// النقل: WebSocket مباشر لسيرفرنا على Cloudflare (relay بس)، بدل WebRTC
// اللي وقع على داتا الموبايل وبروكرز MQTT العامة اللي مكملتش اتصال.
// كود الأوضة بيروح في لينك الاتصال (?room=CODE) عشان الـ Worker يودينا
// للـ Durable Object بتاع الأوضة، وبروتوكول الرسايل نفسه متغيرش.
// الهوست هو المرجع وبيشغّل المحرك، الضيوف يبعتوا hello/actions/ping
// والهوست يبعت snapshot للكل. كود الأوضة هو سر الدخول.
//
// البروتوكول مع السيرفر (JSON):
//   أول رسالة: { t:"join", role, code, key, name }
//   الرد:      { t:"joined", hostPresent } أو { t:"error", reason }
//   الضيف يبعت { t:"guest", msg } والسيرفر يوصلها للهوست { t:"guest", from, msg }
//   الهوست يبعت { t:"host", to?, msg } والسيرفر يوصلها للضيوف { t:"host", msg }
//   السيرفر يبلغ الهوست { t:"presence", key, connected }
//   ويبلغ الضيوف { t:"host-presence", connected }

export interface GuestWire {
  from: string;
  msg: ClientMessage | { type: "ping"; key: string };
}
export interface HostWire { to?: string; msg: HostMessage }

export function encodeWire(wire: GuestWire | HostWire): string {
  return JSON.stringify(wire);
}
export function decodeGuestWire(raw: string): GuestWire | null {
  try {
    const w = JSON.parse(raw) as Partial<GuestWire>;
    if (typeof w.from !== "string" || !w.from || !w.msg || typeof w.msg !== "object") return null;
    const t = (w.msg as { type?: unknown }).type;
    if (t !== "hello" && t !== "action" && t !== "ping") return null;
    return w as GuestWire;
  } catch { return null; }
}
export function decodeHostWire(raw: string): HostWire | null {
  try {
    const w = JSON.parse(raw) as Partial<HostWire>;
    if (!w.msg || typeof w.msg !== "object") return null;
    const t = (w.msg as { type?: unknown }).type;
    if (t !== "snapshot" && t !== "reject") return null;
    return w as HostWire;
  } catch { return null; }
}

// --- الحضور: heartbeat من كل ضيف، والهوست يعلّم disconnected بس بعد
// غياب حقيقي (السيرفر كمان بيبلغ عن قفل الوصلة على طول) ---
export const PING_MS = 3000; // الضيف يبعت ping كل 3 ثواني
export const PRESENCE_TIMEOUT_MS = 10000; // غياب أطول من كده = disconnected

export class Presence {
  private lastSeen = new Map<string, number>();
  seen(key: string, now = Date.now()) { this.lastSeen.set(key, now); }
  forget(key: string) { this.lastSeen.delete(key); }
  isPresent(key: string, now = Date.now()): boolean {
    const at = this.lastSeen.get(key);
    return at !== undefined && now - at <= PRESENCE_TIMEOUT_MS;
  }
  // مفاتيح كانت حاضرة وبقت غايبة من آخر فحص (تتنده دوريًا من الهوست)
  staleKeys(now = Date.now()): string[] {
    const stale: string[] = [];
    this.lastSeen.forEach((at, key) => {
      if (now - at > PRESENCE_TIMEOUT_MS) stale.push(key);
    });
    stale.forEach((k) => this.lastSeen.delete(k));
    return stale;
  }
}

// إعادة الاتصال: تأخير بيكبر لحد سقف، عشان نت بيقطع ميفضلش
// يخبط بسرعة ولا يعلّق للأبد.
export function reconnectDelayMs(retries: number): number {
  return Math.min(1000 + retries * 700, 5000);
}

const logNet = (...args: unknown[]) => {
  try { console.debug("[qadat-net]", ...args); } catch { /* ignore */ }
};

export interface ServerLinkOpts {
  role: "host" | "guest";
  code: string;
  key: string;
  name: string;
  // رسالة من الطرف التاني بصيغة الـ wire القديمة (GuestWire/HostWire JSON)
  onMessage: (payload: string) => void;
  onConnect: () => void; // كل مرة نوصل وندخل الأوضة (أول مرة وبعد أي رجوع)
  onDown?: () => void; // الوصلة وقعت بعد ما كانت شغالة
  onPresence?: (key: string, connected: boolean) => void; // للهوست: ضيف طلع/رجع
  onHostPresence?: (connected: boolean) => void; // للضيف: الهوست طلع/رجع
  onJoinError?: (reason: string) => void; // السيرفر رفض الدخول (أوضة مليانة مثلًا)
}

// وصلة WebSocket واحدة للسيرفر مع إعادة اتصال تلقائية وصندوق رسايل
// تستنى لحد ما الوصلة ترجع (الأكشنز مينفعش تضيع وقت القطع).
export class ServerLink {
  private ws: WebSocket | null = null;
  private closed = false;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private outbox: string[] = [];
  connected = false;

  constructor(private opts: ServerLinkOpts) {
    this.connect();
  }

  private connect() {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${SERVER_URL}${SERVER_URL.includes("?") ? "&" : "?"}room=${normalizeCode(this.opts.code)}`);
    } catch (err) {
      logNet("ws construct failed", String(err));
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return;
      // أول رسالة: دخول الأوضة بالدور والكود
      try {
        ws.send(JSON.stringify({
          t: "join", role: this.opts.role,
          code: normalizeCode(this.opts.code), key: this.opts.key, name: this.opts.name,
        }));
      } catch { /* onclose هيعيد المحاولة */ }
    };
    ws.onmessage = (ev) => {
      if (this.closed || this.ws !== ws) return;
      let m: { t?: unknown; from?: unknown; to?: unknown; msg?: unknown;
        key?: unknown; connected?: unknown; reason?: unknown };
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (!m || typeof m !== "object") return;
      switch (m.t) {
        case "joined": {
          this.retries = 0;
          this.connected = true;
          logNet("joined room", this.opts.code, "as", this.opts.role);
          this.flushOutbox();
          this.opts.onConnect();
          return;
        }
        case "error":
          this.opts.onJoinError?.(typeof m.reason === "string" ? m.reason : "السيرفر رفض الدخول");
          return;
        case "guest": // للهوست: رسالة ضيف
          this.opts.onMessage(JSON.stringify({ from: m.from, msg: m.msg }));
          return;
        case "host": // للضيف: snapshot/reject من الهوست
          this.opts.onMessage(JSON.stringify({ msg: m.msg }));
          return;
        case "presence":
          if (typeof m.key === "string") this.opts.onPresence?.(m.key, !!m.connected);
          return;
        case "host-presence":
          this.opts.onHostPresence?.(!!m.connected);
          return;
      }
    };
    const down = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      const wasConnected = this.connected;
      this.connected = false;
      if (this.closed) return;
      logNet("ws down, retrying");
      if (wasConnected) this.opts.onDown?.();
      this.scheduleRetry();
    };
    ws.onclose = down;
    ws.onerror = () => { try { ws.close(); } catch { /* خلاص */ } };
  }

  private scheduleRetry() {
    if (this.closed || this.retryTimer) return;
    const delay = reconnectDelayMs(this.retries);
    this.retries++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private sendRaw(payload: string) {
    if (this.closed) return;
    if (this.connected && this.ws?.readyState === WebSocket.OPEN) {
      try { this.ws.send(payload); return; } catch { /* تقع في الصندوق */ }
    }
    this.outbox.push(payload);
    if (this.outbox.length > 100) this.outbox.splice(0, this.outbox.length - 100);
  }

  private flushOutbox() {
    const queued = this.outbox;
    this.outbox = [];
    for (const p of queued) this.sendRaw(p);
  }

  // الهوست يبعت snapshot للكل أو reject لضيف بعينه
  sendHost(msg: HostMessage, to?: string) {
    this.sendRaw(JSON.stringify({ t: "host", ...(to ? { to } : {}), msg }));
  }

  // الضيف يبعت hello/action/ping
  sendGuest(msg: ClientMessage | { type: "ping"; key: string }) {
    this.sendRaw(JSON.stringify({ t: "guest", msg }));
  }

  close() {
    this.closed = true;
    this.connected = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    try { this.ws?.close(); } catch { /* خلاص */ }
    this.ws = null;
    this.outbox = [];
  }
}
