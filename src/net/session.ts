import type { GameState, TradeOffer } from "../game/engine";
import { normalizeCode, type RoomState, type Snapshot } from "./room";

// حفظ الجلسة في localStorage عشان الريفريش يرجّعك لنفس الأوضة ومكانك.
// الضيف: الكود والاسم والمفتاح. الهوست: نفس الكود + حالة اللعبة كاملة.

export const SESSION_KEY = "qadat-session";
export const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // يوم كامل

export interface HostSave {
  room: RoomState;
  game: GameState | null;
  timer: Snapshot["timer"];
  offer: TradeOffer | null;
  chat: string[];
  diceSeq: number;
  focusTile: number;
  pendingDouble: boolean;
  grantUsed: boolean;
}

export interface Session {
  v: 1;
  role: "host" | "guest";
  code: string;
  name: string;
  key: string;
  savedAt: number;
  host?: HostSave;
}

export function makeSession(
  role: Session["role"], code: string, name: string, key: string,
  host?: HostSave, now = Date.now(),
): Session {
  return { v: 1, role, code: normalizeCode(code), name, key, savedAt: now, ...(host ? { host } : {}) };
}

export function parseSession(raw: string | null | undefined, now = Date.now()): Session | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<Session>;
    if (s.v !== 1) return null;
    if (s.role !== "host" && s.role !== "guest") return null;
    if (typeof s.code !== "string" || normalizeCode(s.code).length < 4) return null;
    if (typeof s.name !== "string" || !s.name.trim()) return null;
    if (typeof s.key !== "string" || !s.key) return null;
    if (typeof s.savedAt !== "number" || now - s.savedAt > SESSION_MAX_AGE_MS) return null;
    if (s.role === "host") {
      const h = s.host;
      if (!h || typeof h !== "object" || !h.room || !Array.isArray(h.room.members)) return null;
      if (normalizeCode(h.room.code ?? "") !== normalizeCode(s.code)) return null;
    }
    return { ...(s as Session), code: normalizeCode(s.code) };
  } catch {
    return null;
  }
}

export type RestorePlan =
  | { kind: "host"; session: Session }
  | { kind: "guest"; code: string; name: string; restored: boolean }
  | { kind: "none" };

// لينك دعوة لأوضة تانية غير جلستك = ادخل الدعوة. غير كده ارجع لجلستك.
export function decideRestore(session: Session | null, inviteCode: string, savedName: string): RestorePlan {
  const invite = normalizeCode(inviteCode);
  if (invite && (!session || session.code !== invite)) {
    return savedName.trim()
      ? { kind: "guest", code: invite, name: savedName.trim(), restored: false }
      : { kind: "none" }; // هيكتب اسمه ويدوس دخول
  }
  if (!session) return { kind: "none" };
  if (session.role === "host") return { kind: "host", session };
  return { kind: "guest", code: session.code, name: session.name, restored: true };
}

// حالة الهوست بعد الرجوع: الضيوف يبانوا غير متصلين لحد ما يرجعوا يتصلوا،
// والتايمر يتصفّر عشان الدور ميخلصش على طول بعد الريفريش.
export function reviveHostSave(save: HostSave, adminKey: string, now = Date.now()): HostSave {
  const room: RoomState = structuredClone(save.room);
  room.members.forEach((m) => { m.connected = m.key === adminKey; });
  const game: GameState | null = save.game ? structuredClone(save.game) : null;
  if (game) {
    game.players.forEach((p) => { p.disconnected = !p.bot && p.key !== adminKey; });
  }
  const playing = room.phase === "playing" && game && game.phase !== "over";
  return {
    ...structuredClone(save),
    room,
    game,
    timer: playing
      ? { endsAt: now + 60000, grant: null, grantEndsAt: 0 }
      : { endsAt: 0, grant: null, grantEndsAt: 0 },
  };
}

// --- إعادة محاولة الدخول ---
export const HELLO_RETRY_MS = 1500; // إعادة إرسال hello لحد ما يوصل snapshot
export const CONN_STUCK_MS = 8000; // اتصال مفتحش في الوقت ده = جرّب اتصال جديد
export const JOIN_TIMEOUT_MS = 25000; // بعد كده نعرض خطأ وزرار إعادة محاولة

export function joinTimedOut(startedAt: number, now: number): boolean {
  return now - startedAt >= JOIN_TIMEOUT_MS;
}
export function connStuck(openedAt: number | null, connStartedAt: number, now: number): boolean {
  return openedAt === null && now - connStartedAt >= CONN_STUCK_MS;
}
// باك أوف إعادة الاتصال أثناء اللعب: 1.5 ثانية وتزيد لحد 5 ثواني
export function reconnectDelayMs(retries: number): number {
  return Math.min(1500 + retries * 700, 5000);
}

// STUN/TURN عشان الاتصال يعدّي من شبكات الموبايل والراوترات الصعبة
export const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  {
    urls: ["turn:eu-0.turn.peerjs.com:3478", "turn:us-0.turn.peerjs.com:3478"],
    username: "peerjs",
    credential: "peerjsp",
  },
];
