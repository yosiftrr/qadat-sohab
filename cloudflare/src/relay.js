// منطق الـ relay النقي لأوضة واحدة (من غير شبكة) عشان يبقى قابل للاختبار.
// كل أوضة ليها Durable Object لوحدها، والسيرفر وسيط بس: الهوست (الأدمن)
// هو المرجع وبيشغّل محرك اللعبة، والسيرفر بيمرر رسايل الضيوف للهوست
// وsnapshot الهوست للضيوف، وبيبلغ عن الحضور والانقطاع.
//
// البروتوكول (JSON على WebSocket) — نفس بروتوكول سيرفر Render القديم بالظبط:
//   العميل -> السيرفر أول رسالة: { t:"join", role:"host"|"guest", code, key, name }
//   السيرفر -> العميل:           { t:"joined", role, code, hostPresent }
//                                أو { t:"error", reason }
//   الضيف  -> السيرفر:           { t:"guest", msg }   (hello/action/ping)
//   السيرفر -> الهوست:           { t:"guest", from, msg }
//   الهوست -> السيرفر:           { t:"host", to?, msg } (snapshot/reject)
//   السيرفر -> الضيوف:           { t:"host", msg }     (للكل أو لـ to بس)
//   السيرفر -> الهوست:           { t:"presence", key, connected }
//   السيرفر -> الضيوف:           { t:"host-presence", connected }

export const ROOM_GRACE_MS = 10 * 60 * 1000; // أوضة فاضية تمامًا تعيش قد إيه قبل التنضيف
export const MAX_GUESTS_PER_ROOM = 8; // أكتر من سعة اللعبة بكتير، بس ضد الإساءة
export const JOIN_DEADLINE_MS = 10000; // أول رسالة لازم تكون join في خلال كده
export const MAX_MESSAGE_BYTES = 256 * 1024;

export const normalizeCode = (raw) =>
  String(raw ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

const clean = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// التحقق من رسالة الانضمام. بيرجع { role, code, key, name } أو null.
export function parseJoin(raw) {
  let m;
  try { m = JSON.parse(raw); } catch { return null; }
  if (!m || typeof m !== "object" || m.t !== "join") return null;
  if (m.role !== "host" && m.role !== "guest") return null;
  const code = normalizeCode(m.code);
  const key = clean(m.key, 64);
  const name = clean(m.name, 40);
  if (code.length < 4 || !key) return null;
  return { role: m.role, code, key, name };
}

// أي رسالة بعد الانضمام: لازم تكون بالاتجاه الصح لدور المرسل.
export function parseRelay(raw, role) {
  let m;
  try { m = JSON.parse(raw); } catch { return null; }
  if (!m || typeof m !== "object" || !m.msg || typeof m.msg !== "object") return null;
  if (role === "guest") {
    if (m.t !== "guest") return null;
    const t = m.msg.type;
    if (t !== "hello" && t !== "action" && t !== "ping") return null;
    return { kind: "guest", msg: m.msg };
  }
  if (m.t !== "host") return null;
  const t = m.msg.type;
  if (t !== "snapshot" && t !== "reject") return null;
  return { kind: "host", to: clean(m.to, 64) || undefined, msg: m.msg };
}

// الـ peers هنا قايمة الوصلات الحالية في الأوضة، كل واحدة:
// { socket, role: "host"|"guest"|null, key, seq } — role null يعني لسه
// مبعتش join. الـ socket أي حاجة ليها send(string) وclose() عشان الاختبار.
// في الـ Durable Object القايمة بتتبني من getWebSockets() + الـ attachments،
// فالحالة بتفضل صح حتى بعد ما الـ DO ينام ويصحى (Hibernation).

export const hostPeer = (peers) => peers.find((p) => p.role === "host") ?? null;
export const guestPeers = (peers) => peers.filter((p) => p.role === "guest");

// خطة انضمام وصلة جديدة (self) بدور ومفتاح معينين وسط الـ peers الحاليين.
// نفس الدور/المفتاح موجود (ريفريش أو إعادة اتصال): القديم يتبدل ويتقفل.
// بيرجع { replaced: [peers], hostPresent } أو { error } لو الأوضة مليانة.
export function planJoin(peers, { role, key }, self) {
  const others = peers.filter((p) => p.socket !== self);
  if (role === "host") {
    return {
      replaced: others.filter((p) => p.role === "host"),
      hostPresent: true,
    };
  }
  const sameKey = others.filter((p) => p.role === "guest" && p.key === key);
  const guestCount = new Set(guestPeers(others).map((p) => p.key)).size;
  if (sameKey.length === 0 && guestCount >= MAX_GUESTS_PER_ROOM) {
    return { error: "الأوضة مليانة" };
  }
  return { replaced: sameKey, hostPresent: !!hostPeer(others) };
}

// هل الوصلة دي هي أحدث وصلة لصاحبها؟ لو في وصلة أجدد بنفس الدور
// والمفتاح (صاحبها رجع بوصلة جديدة)، قفل القديمة مش انقطاع ومحدش يتبلغ.
export function isCurrentPeer(peers, peer) {
  return !peers.some((p) => p.socket !== peer.socket
    && p.role === peer.role && p.key === peer.key && p.seq > peer.seq);
}

const send = (socket, obj) => {
  try { socket.send(JSON.stringify(obj)); return true; } catch { return false; }
};

// تمرير رسالة ضيف للهوست. بيرجع true لو وصلت (في هوست أصلًا).
export function relayGuest(peers, fromKey, msg) {
  const host = hostPeer(peers);
  if (!host) return false;
  return send(host.socket, { t: "guest", from: fromKey, msg });
}

// تمرير رسالة هوست للضيوف: للكل، أو لضيف بعينه لو to موجودة.
// بيرجع عدد اللي وصلتهم.
export function relayHost(peers, to, msg) {
  if (to) {
    const g = guestPeers(peers).find((p) => p.key === to);
    return g && send(g.socket, { t: "host", msg }) ? 1 : 0;
  }
  let n = 0;
  for (const g of guestPeers(peers)) if (send(g.socket, { t: "host", msg })) n++;
  return n;
}

export function notifyHostPresence(peers, key, connected) {
  const host = hostPeer(peers);
  if (host) send(host.socket, { t: "presence", key, connected });
}

export function notifyGuestsHostPresence(peers, connected) {
  for (const g of guestPeers(peers)) send(g.socket, { t: "host-presence", connected });
}
