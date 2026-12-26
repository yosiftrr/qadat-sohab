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

export const MAX_PLAYERS = 4; // سقف اللعبة، مش عدد بيختاره الأدمن

export interface RoomState {
  code: string;
  phase: RoomPhase;
  members: Member[];
  botCount: number; // الأدمن بيختاره في شاشة الانتظار وقت البدء، صفر = من غير بوتس
}

export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // من غير حروف بتتلخبط
export function makeRoomCode(rng = Math.random): string {
  let code = "";
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)];
  return code;
}
export const normalizeCode = (raw: string) =>
  raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

// الأوضة بتتعمل من غير تحديد عدد: اللي يخش براحته لحد MAX_PLAYERS،
// والأدمن يبدأ وقت ما الكل يبقى جاهز ويختار البوتس ساعتها.
export function createRoom(code: string, admin: { key: string; name: string }): RoomState {
  return {
    code, phase: "waiting", botCount: 0,
    members: [{ key: admin.key, name: admin.name, admin: true, connected: true }],
  };
}

export type JoinResult =
  | { ok: true; rejoined: boolean }
  | { ok: false; reason: string };

// ضيف بيدخل بالكود. لو كان موجود قبل كده (نفس المفتاح، أو نفس الاسم وهو
// disconnected) بيرجع مكانه. الأوضة بتستقبل لحد MAX_PLAYERS طول ما اللعبة مبدأتش.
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
  if (room.members.length >= MAX_PLAYERS) return { ok: false, reason: "الأوضة كاملة، فيها 4 لعيبة خلاص" };
  room.members.push({ key: guest.key, name: guest.name, admin: false, connected: true });
  clampBotCount(room); // دخل بشر جديد، البوتس المختارة متزودش الإجمالي عن السقف
  return { ok: true, rejoined: false };
}

export function setConnected(room: RoomState, key: string, connected: boolean) {
  const m = room.members.find((x) => x.key === key);
  if (m) m.connected = connected;
}

export const connectedHumans = (room: RoomState) => room.members.filter((m) => m.connected);

// أكتر عدد بوتس ينفع دلوقتي: السقف ناقص البشر الموجودين
export const maxBots = (room: RoomState) =>
  Math.max(0, MAX_PLAYERS - connectedHumans(room).length);

export function clampBotCount(room: RoomState): number {
  room.botCount = Math.min(Math.max(0, Math.floor(room.botCount) || 0), maxBots(room));
  return room.botCount;
}

export function setBotCount(room: RoomState, count: number): number {
  room.botCount = count;
  return clampBotCount(room);
}

// الأدمن بس اللي يبدأ، وقت ما يحب، بشرط الإجمالي (بشر + بوتس) اتنين على الأقل
// وميعديش السقف. صفر بوتس اختيار صريح عادي.
export function canStart(room: RoomState, byKey: string, botCount = room.botCount): boolean {
  const me = room.members.find((m) => m.key === byKey);
  const humans = connectedHumans(room).length;
  const bots = Math.floor(botCount);
  return room.phase === "waiting" && !!me?.admin && humans >= 1
    && Number.isInteger(botCount) && bots >= 0
    && humans + bots >= 2 && humans + bots <= MAX_PLAYERS;
}

export function startSeats(room: RoomState, botNames: string[], botCount = room.botCount): { name: string; bot: boolean; key: string }[] {
  const humans = connectedHumans(room).map((m) => ({ name: m.name, bot: false, key: m.key }));
  const seats = [...humans];
  const bots = Math.min(Math.max(0, Math.floor(botCount) || 0), MAX_PLAYERS - seats.length);
  for (let bi = 0; bi < bots; bi++) {
    seats.push({ name: `بوت · ${botNames[bi % botNames.length]}`, bot: true, key: `bot-${bi}` });
  }
  return seats;
}

// «العب تاني»: نرجع لشاشة انتظار نفس الأوضة بنفس الصحاب المتصلين
export function backToWaiting(room: RoomState) {
  room.phase = "waiting";
  room.members = room.members.filter((m) => m.connected || m.admin);
  clampBotCount(room);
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
  | { kind: "setBots"; botCount: number }
  | { kind: "start"; botCount: number };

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
  if (action.kind === "start") return canStart(room, actorKey, action.botCount);
  if (action.kind === "setBots") return room.phase === "waiting" && !!member.admin;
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
