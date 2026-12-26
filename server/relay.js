// منطق الـ relay النقي (من غير شبكة) عشان يبقى قابل للاختبار.
// السيرفر وسيط بس: الهوست (الأدمن) هو المرجع وبيشغّل محرك اللعبة،
// والسيرفر بيمرر رسايل الضيوف للهوست وsnapshot الهوست للضيوف،
// وبيبلغ عن الحضور والانقطاع، وبينضف الأوض الفاضية.
//
// البروتوكول (JSON على WebSocket):
//   العميل -> السيرفر أول رسالة: { t:"join", role:"host"|"guest", code, key, name }
//   السيرفر -> العميل:           { t:"joined", role, code, hostPresent }
//                                أو { t:"error", reason }
//   الضيف  -> السيرفر:           { t:"guest", msg }   (hello/action/ping)
//   السيرفر -> الهوست:           { t:"guest", from, msg }
//   الهوست -> السيرفر:           { t:"host", to?, msg } (snapshot/reject)
//   السيرفر -> الضيوف:           { t:"host", msg }     (للكل أو لـ to بس)
//   السيرفر -> الهوست:           { t:"presence", key, connected }
//   السيرفر -> الضيوف:           { t:"host-presence", connected }

export const ROOM_GRACE_MS = 10 * 60 * 1000; // أوضة من غير هوست تعيش قد إيه (ريفريش الهوست)
export const MAX_GUESTS_PER_ROOM = 8; // أكتر من سعة اللعبة بكتير، بس ضد الإساءة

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

// سجل الأوض. كل أوضة: هوست واحد (أو null لو بيعمل ريفريش) وضيوف بمفاتيحهم.
// الـ socket هنا أي حاجة ليها send(string) وclose() عشان الاختبار يبقى سهل.
export class Rooms {
  constructor() {
    this.rooms = new Map(); // code -> { host, guests: Map<key, socket>, emptySince }
  }

  get(code) { return this.rooms.get(code); }
  get size() { return this.rooms.size; }

  // انضمام هوست أو ضيف. لو نفس الدور/المفتاح موجود (ريفريش أو إعادة اتصال)
  // القديم بيتبدل بالجديد وبيتقفل. بيرجع { room, replaced, hostPresent }
  // أو { error } لو الأوضة مليانة ضيوف جداد.
  join({ role, code, key }, socket, now = Date.now()) {
    let room = this.rooms.get(code);
    if (!room) {
      room = { host: null, guests: new Map(), emptySince: null };
      this.rooms.set(code, room);
    }
    room.emptySince = null;
    let replaced = null;
    if (role === "host") {
      if (room.host && room.host.socket !== socket) replaced = room.host.socket;
      room.host = { key, socket };
    } else {
      const old = room.guests.get(key);
      if (!old && room.guests.size >= MAX_GUESTS_PER_ROOM) {
        return { error: "الأوضة مليانة" };
      }
      if (old && old !== socket) replaced = old;
      room.guests.set(key, socket);
    }
    return { room, replaced, hostPresent: !!room.host };
  }

  // فصل socket. بيرجع وصف اللي حصل عشان السيرفر يبلغ الباقيين،
  // أو null لو الـ socket ده كان اتبدل أصلًا (قفل قديم بعد رجوع صاحبه).
  leave(code, role, key, socket, now = Date.now()) {
    const room = this.rooms.get(code);
    if (!room) return null;
    if (role === "host") {
      if (!room.host || room.host.socket !== socket) return null;
      room.host = null;
      if (room.guests.size === 0) room.emptySince = now;
      return { kind: "host-gone", room };
    }
    if (room.guests.get(key) !== socket) return null;
    room.guests.delete(key);
    if (!room.host && room.guests.size === 0) room.emptySince = now;
    return { kind: "guest-gone", room };
  }

  // تنضيف: أوضة فاضية تمامًا من مدة أطول من المهلة تتمسح.
  // (أوضة فيها ضيوف والهوست بيعمل ريفريش مبتتمسحش.)
  sweep(now = Date.now()) {
    let removed = 0;
    for (const [code, room] of this.rooms) {
      if (!room.host && room.guests.size === 0
        && room.emptySince !== null && now - room.emptySince > ROOM_GRACE_MS) {
        this.rooms.delete(code);
        removed++;
      }
    }
    return removed;
  }
}

const send = (socket, obj) => {
  try { socket.send(JSON.stringify(obj)); return true; } catch { return false; }
};

// تمرير رسالة ضيف للهوست. بيرجع true لو وصلت (في هوست أصلًا).
export function relayGuest(room, fromKey, msg) {
  if (!room?.host) return false;
  return send(room.host.socket, { t: "guest", from: fromKey, msg });
}

// تمرير رسالة هوست للضيوف: للكل، أو لضيف بعينه لو to موجودة.
// بيرجع عدد اللي وصلتهم.
export function relayHost(room, to, msg) {
  if (!room) return 0;
  if (to) {
    const s = room.guests.get(to);
    return s && send(s, { t: "host", msg }) ? 1 : 0;
  }
  let n = 0;
  for (const s of room.guests.values()) if (send(s, { t: "host", msg })) n++;
  return n;
}

export function notifyHostPresence(room, key, connected) {
  if (room?.host) send(room.host.socket, { t: "presence", key, connected });
}

export function notifyGuestsHostPresence(room, connected) {
  if (!room) return;
  for (const s of room.guests.values()) send(s, { t: "host-presence", connected });
}
