// سيرفر قعدة صحاب: relay خفيف على WebSocket، بيشتغل على Render free.
// الهوست (الأدمن) هو المرجع وبيشغّل محرك اللعبة من متصفحه، والسيرفر
// بيمرر الرسايل بس. GET / للـ health check.
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import {
  Rooms, parseJoin, parseRelay, relayGuest, relayHost,
  notifyHostPresence, notifyGuestsHostPresence,
} from "./relay.js";

const PORT = process.env.PORT || 8787;
const JOIN_DEADLINE_MS = 10000; // أول رسالة لازم تكون join في خلال كده
const HEARTBEAT_MS = 30000;

const rooms = new Rooms();

const httpServer = createServer((req, res) => {
  if (req.method === "GET" && (req.url === "/" || req.url === "/healthz")) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("OK — qadat-sohab relay شغال");
    return;
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("مش هنا");
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: 256 * 1024 });

wss.on("connection", (socket) => {
  socket.isAlive = true;
  socket.on("pong", () => { socket.isAlive = true; });

  let joined = null; // { role, code, key }
  const joinTimer = setTimeout(() => {
    if (!joined) { try { socket.close(4001, "join timeout"); } catch { /* خلاص */ } }
  }, JOIN_DEADLINE_MS);

  socket.on("message", (data) => {
    const raw = data.toString();
    if (!joined) {
      const join = parseJoin(raw);
      if (!join) {
        try { socket.send(JSON.stringify({ t: "error", reason: "رسالة دخول غلط" })); } catch { /* خلاص */ }
        try { socket.close(4002, "bad join"); } catch { /* خلاص */ }
        return;
      }
      const res = rooms.join(join, socket);
      if (res.error) {
        try { socket.send(JSON.stringify({ t: "error", reason: res.error })); } catch { /* خلاص */ }
        try { socket.close(4003, "room full"); } catch { /* خلاص */ }
        return;
      }
      joined = join;
      clearTimeout(joinTimer);
      // نفس الشخص رجع (ريفريش/إعادة اتصال): اقفل وصلة القديمة
      if (res.replaced) { try { res.replaced.close(4004, "replaced"); } catch { /* خلاص */ } }
      try {
        socket.send(JSON.stringify({
          t: "joined", role: join.role, code: join.code, hostPresent: res.hostPresent,
        }));
      } catch { /* خلاص */ }
      if (join.role === "host") notifyGuestsHostPresence(res.room, true);
      else notifyHostPresence(res.room, join.key, true);
      return;
    }

    const relay = parseRelay(raw, joined.role);
    if (!relay) return; // رسالة غريبة أو باتجاه غلط: تجاهل
    const room = rooms.get(joined.code);
    if (!room) return;
    if (relay.kind === "guest") relayGuest(room, joined.key, relay.msg);
    else relayHost(room, relay.to, relay.msg);
  });

  const onGone = () => {
    clearTimeout(joinTimer);
    if (!joined) return;
    const { role, code, key } = joined;
    joined = null;
    const res = rooms.leave(code, role, key, socket);
    if (!res) return; // كان اتبدل بوصلة أجدد، متبلغش حد إنه طلع
    if (res.kind === "host-gone") notifyGuestsHostPresence(res.room, false);
    else notifyHostPresence(res.room, key, false);
  };
  socket.on("close", onGone);
  socket.on("error", onGone);
});

// نبض: وصلة ميتة (نت قطع من غير قفل) تتقفل عشان الحضور يبقى صادق
const heartbeat = setInterval(() => {
  for (const socket of wss.clients) {
    if (!socket.isAlive) { try { socket.terminate(); } catch { /* خلاص */ } continue; }
    socket.isAlive = false;
    try { socket.ping(); } catch { /* خلاص */ }
  }
  rooms.sweep();
}, HEARTBEAT_MS);
heartbeat.unref?.();

httpServer.listen(PORT, () => {
  console.log(`qadat-sohab relay listening on :${PORT}`);
});
