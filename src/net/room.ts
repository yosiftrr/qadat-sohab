import type { GameState, TradeOffer } from "../game/engine";

// منطق الأوضة النقي (من غير شبكة) عشان يبقى قابل للاختبار.
// الهوست هو الأدمن وهو اللي بيشغل المحرك وبيبعت الحالة للضيوف.

export interface Member {
  key: string;
  name: string;
  admin: boolean;
  connected: boolean;
}

export type RoomPhase = "waiting" | "playing";

export interface RoomState {
  code: string;
  capacity: 2 | 3 | 4;
  botsEnabled: boolean;
  phase: RoomPhase;
  members: Member[];
}

export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // من غير حروف بتتلخبط
export function makeRoomCode(rng = Math.random): string {
  let code = "";
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)];
  return code;
}
export const peerIdForCode = (code: string) => `qadat-sohab-${code.toUpperCase()}`;
export const normalizeCode = (raw: string) =>
  raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

export function createRoom(code: string, capacity: 2 | 3 | 4, botsEnabled: boolean, admin: { key: string; name: string }): RoomState {
  return {
    code, capacity, botsEnabled, phase: "waiting",
    members: [{ key: admin.key, name: admin.name, admin: true, connected: true }],
  };
}

export type JoinResult =
  | { ok: true; rejoined: boolean }
  | { ok: false; reason: string };

// ضيف بيدخل بالكود. لو كان موجود قبل كده (نفس المفتاح، أو نفس الاسم وهو
// disconnected) بيرجع مكانه. الأوضة بتقفل عند العدد المختار.
export function joinRoom(room: RoomState, guest: { key: string; name: string }): JoinResult {
  const byKey = room.members.find((m) => m.key === guest.key);
  if (byKey) {
    byKey.connected = true;
    byKey.name = guest.name || byKey.name;
    return { ok: true, rejoined: true };
  }
  const byName = room.members.find((m) => !m.connected && m.name === guest.name);
  if (byName) {
    byName.key = guest.key;
    byName.connected = true;
    return { ok: true, rejoined: true };
  }
  if (room.phase === "playing") return { ok: false, reason: "اللعبة بدأت خلاص، استنى الجولة الجاية" };
  if (room.members.length >= room.capacity) return { ok: false, reason: "الأوضة كاملة" };
  room.members.push({ key: guest.key, name: guest.name, admin: false, connected: true });
  return { ok: true, rejoined: false };
}

export function setConnected(room: RoomState, key: string, connected: boolean) {
  const m = room.members.find((x) => x.key === key);
  if (m) m.connected = connected;
}

export const connectedHumans = (room: RoomState) => room.members.filter((m) => m.connected);

// الأدمن بس اللي يبدأ. من غير بوتس لازم يكونوا اتنين على الأقل،
// ولو البوتس مفعلة يقدر يبدأ لوحده على طول والبوتس تكمل الكراسي.
export function canStart(room: RoomState, byKey: string): boolean {
  const me = room.members.find((m) => m.key === byKey);
  const humans = connectedHumans(room).length;
  return room.phase === "waiting" && !!me?.admin && (room.botsEnabled ? humans >= 1 : humans >= 2);
}

export function startSeats(room: RoomState, botNames: string[]): { name: string; bot: boolean; key: string }[] {
  const humans = connectedHumans(room).map((m) => ({ name: m.name, bot: false, key: m.key }));
  const seats = [...humans];
  if (room.botsEnabled) {
    let bi = 0;
    while (seats.length < room.capacity) {
      seats.push({ name: `بوت · ${botNames[bi % botNames.length]}`, bot: true, key: `bot-${bi}` });
      bi++;
    }
  }
  return seats;
}

// «العب تاني»: نرجع لشاشة انتظار نفس الأوضة بنفس الصحاب المتصلين
export function backToWaiting(room: RoomState) {
  room.phase = "waiting";
  room.members = room.members.filter((m) => m.connected || m.admin);
}

// --- بروتوكول الرسائل ---
export type ClientAction =
  | { kind: "roll" }
  | { kind: "buy" }
  | { kind: "decline" }
  | { kind: "endTurn" }
  | { kind: "payPrison" }
  | { kind: "build"; tile: number }
  | { kind: "sellHouse"; tile: number }
  | { kind: "sellProperty"; tile: number }
  | { kind: "tradeOffer"; offer: Omit<TradeOffer, "from"> }
  | { kind: "tradeRespond"; accept: boolean }
  | { kind: "bail" }
  | { kind: "bankrupt" }
  | { kind: "grant" }
  | { kind: "chat"; phrase: string }
  | { kind: "playAgain" }
  | { kind: "start" };

export type ClientMessage =
  | { type: "hello"; key: string; name: string }
  | { type: "action"; action: ClientAction };

export interface TimerState {
  endsAt: number; // epoch ms لنهاية وقت الدور
  grant: null | "time" | "disc";
  grantEndsAt: number; // آخر معاد لدوس زرار الوقت الزيادة
}

export interface Snapshot {
  type: "snapshot";
  room: RoomState;
  game: GameState | null;
  timer: TimerState;
  offer: TradeOffer | null;
  chat: string[];
  diceSeq: number; // بيزيد مع كل رمية عشان الأنيميشن يبان عند الكل
  focusTile: number; // الخانة اللي اللاعب وقف عليها، الكارت بيفتح عليها عند الكل
}

export type HostMessage = Snapshot | { type: "reject"; reason: string };

// مين يقدر يعمل إيه؟ الهوست بيتحقق قبل ما يطبق أي أكشن جاي من ضيف.
export function authorizeAction(
  room: RoomState,
  game: GameState | null,
  actorKey: string,
  action: ClientAction,
): boolean {
  const member = room.members.find((m) => m.key === actorKey);
  if (!member || !member.connected) return false;
  if (action.kind === "start") return canStart(room, actorKey);
  if (action.kind === "chat" || action.kind === "playAgain" || action.kind === "grant") {
    return action.kind !== "playAgain" || game?.phase === "over";
  }
  if (!game || game.phase === "over") return false;
  const me = game.players.find((p) => p.key === actorKey);
  if (!me || me.bot || !me.alive) return false;
  switch (action.kind) {
    case "roll":
    case "buy":
    case "decline":
      return game.turn === me.id && (action.kind === "buy" || action.kind === "decline"
        ? game.phase === "buy"
        : game.phase === "roll");
    case "endTurn":
      return game.turn === me.id && game.phase === "end";
    case "payPrison":
      return game.turn === me.id && game.phase === "roll" && me.prison > 0 && me.cash >= 50;
    case "build":
    case "sellHouse":
      return game.turn === me.id && (game.phase === "roll" || game.phase === "end")
        && game.props[action.tile]?.owner === me.id;
    case "sellProperty":
      // البيع للبنك في دورك بس، وينفع وانت في الدين عشان تطلع منه
      return game.turn === me.id && (game.phase === "roll" || game.phase === "end" || game.phase === "debt")
        && game.props[action.tile]?.owner === me.id;
    case "tradeOffer":
      // الديل متاح لأي لاعب في أي وقت، حتى لو مش دوره
      return action.offer.to !== me.id
        && !!game.players[action.offer.to]?.alive;
    case "tradeRespond":
      return true; // الهوست بيتحقق إن العرض موجه للاعب ده فعلًا
    case "bail": {
      const debtor = game.players.find((p) => p.alive && p.cash < 0);
      return game.phase === "debt" && !!debtor && debtor.id !== me.id;
    }
    case "bankrupt": {
      const debtor = game.players.find((p) => p.alive && p.cash < 0);
      return game.phase === "debt" && debtor?.id === me.id;
    }
    default:
      return false;
  }
}
