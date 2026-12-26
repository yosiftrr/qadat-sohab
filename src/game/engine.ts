import { TILES, SETS, POS, AIRPORT_RENT, HOUSE_MULT, type SetId } from "./board";

// قواعد ثابتة زي اللعبة العادية: مفيش إعدادات.
// مفيش مزاد (الرفض = تعدي)، مفيش رهن، مفيش إيجار مضاعف عند إكمال المجموعة،
// الإجازة = ضياع دور بس، بناء متساوي، فلوس البداية $2,000.
export const STARTING_CASH = 2000;

export interface Player {
  id: number; key: string; name: string; color: string; bot: boolean;
  cash: number; pos: number; alive: boolean; prison: number; skip: number; disconnected: boolean;
}
export interface PropState { owner: number; houses: number }
// مفيش مرحلة دين: الرصيد بيبقى سالب عادي واللاعب واقف لحد ما يرجع موجب أو ينسحب
export type Phase = "roll" | "buy" | "end" | "over";

export interface TradeOffer {
  from: number; to: number; giveCash: number; getCash: number; giveProps: number[]; getProps: number[];
}

export interface GameState {
  players: Player[];
  props: PropState[];
  turn: number;
  phase: Phase;
  doubles: number;
  lastDice: [number, number];
  debtTo: number; // creditor player id or -1 bank
  winner: number;
  log: string[];
}

// 4 ألوان لاعبين متباعدة جدًا في الدرجة ومضيئة على الغامق، ومش شبه ألوان المجموعات المطفية:
// نعناعي، كهرماني، وردي مرجاني، سماوي
export const PLAYER_COLORS = ["#2EE6A8", "#FFB52E", "#FF5C7A", "#4CC9F0"];
export const BOT_NAMES = ["عمر", "كريم", "نور", "سارة"];

export function createGame(
  seats: { name: string; bot: boolean; key: string }[],
  rng = Math.random,
  shuffle = true,
): GameState {
  const order = seats.map((_, i) => i);
  if (shuffle) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  const players: Player[] = order.map((src, id) => ({
    id, key: seats[src].key, name: seats[src].name, bot: seats[src].bot,
    color: PLAYER_COLORS[src % PLAYER_COLORS.length],
    cash: STARTING_CASH, pos: 0, alive: true, prison: 0, skip: 0, disconnected: false,
  }));
  return {
    players,
    props: TILES.map(() => ({ owner: -1, houses: 0 })),
    turn: 0, phase: "roll", doubles: 0, lastDice: [5, 3],
    debtTo: -1, winner: -1,
    log: [`اللعبة بدأت، كل واحد معاه $${STARTING_CASH.toLocaleString()}`],
  };
}

export const clone = (s: GameState): GameState => structuredClone(s);
export function log(s: GameState, msg: string) { s.log = [msg, ...s.log].slice(0, 30); }
export const cur = (s: GameState) => s.players[s.turn];
export const ownedBy = (s: GameState, pid: number) =>
  TILES.map((t, i) => ({ t, i })).filter(({ i }) => s.props[i].owner === pid);
export const setTiles = (set: SetId) => TILES.map((t, i) => ({ t, i })).filter(({ t }) => t.set === set);
export const ownsFullSet = (s: GameState, pid: number, set: SetId) =>
  setTiles(set).every(({ i }) => s.props[i].owner === pid);

export function rentOf(s: GameState, tileIdx: number, diceTotal: number): number {
  const t = TILES[tileIdx], p = s.props[tileIdx];
  if (p.owner < 0) return 0;
  if (t.kind === "airport") {
    const n = TILES.filter((x, i) => x.kind === "airport" && s.props[i].owner === p.owner).length;
    return AIRPORT_RENT[n];
  }
  if (t.kind === "utility") {
    const n = TILES.filter((x, i) => x.kind === "utility" && s.props[i].owner === p.owner).length;
    return diceTotal * (n === 2 ? 10 : 4);
  }
  if (!t.rent || !t.set) return 0;
  if (p.houses > 0) return t.rent * HOUSE_MULT[p.houses - 1];
  return t.rent; // مفيش إيجار مضاعف عند إكمال المجموعة
}

// الإيجار بعد التطويرة الجاية (بيت أو فندق)، للكارت الصغير
export function nextRentOf(s: GameState, tileIdx: number): number {
  const t = TILES[tileIdx], p = s.props[tileIdx];
  if (!t.rent || !t.set || p.houses >= 5) return 0;
  return t.rent * HOUSE_MULT[p.houses];
}

export const buildCost = (tileIdx: number) => {
  const set = TILES[tileIdx].set;
  return set ? SETS[set].buildCost : 0;
};

export function canBuild(s: GameState, pid: number, tileIdx: number): boolean {
  const t = TILES[tileIdx], p = s.props[tileIdx];
  if (!t.set || p.owner !== pid || p.houses >= 5) return false;
  if (!ownsFullSet(s, pid, t.set)) return false;
  if (s.players[pid].cash < buildCost(tileIdx)) return false;
  // بناء متساوي دايمًا
  const min = Math.min(...setTiles(t.set).map(({ i }) => s.props[i].houses));
  return p.houses <= min;
}
export function build(s: GameState, pid: number, tileIdx: number): boolean {
  if (!canBuild(s, pid, tileIdx)) return false;
  s.players[pid].cash -= buildCost(tileIdx);
  s.props[tileIdx].houses++;
  log(s, `${s.players[pid].name} بنى ${s.props[tileIdx].houses === 5 ? "فندق" : "بيت"} في ${TILES[tileIdx].name}`);
  return true;
}
export function sellHouse(s: GameState, pid: number, tileIdx: number): boolean {
  const p = s.props[tileIdx];
  if (p.owner !== pid || p.houses === 0) return false;
  p.houses--;
  s.players[pid].cash += Math.floor(buildCost(tileIdx) / 2);
  log(s, `${s.players[pid].name} باع بيت في ${TILES[tileIdx].name}`);
  return true;
}

// قيمة البيع للبنك: نص سعر البلد + نص تكلفة كل بيت/فندق عليها
export function sellValue(s: GameState, tileIdx: number): number {
  const price = TILES[tileIdx].price ?? 0;
  return Math.floor(price / 2) + s.props[tileIdx].houses * Math.floor(buildCost(tileIdx) / 2);
}
export function sellProperty(s: GameState, pid: number, tileIdx: number): boolean {
  const p = s.props[tileIdx];
  if (p.owner !== pid || !TILES[tileIdx].price) return false;
  const value = sellValue(s, tileIdx);
  s.players[pid].cash += value;
  p.owner = -1; p.houses = 0;
  log(s, `${s.players[pid].name} باع ${TILES[tileIdx].name} للبنك بـ $${value}`);
  return true;
}

export function buy(s: GameState, pid: number, tileIdx: number): boolean {
  const p = s.players[pid], price = TILES[tileIdx].price ?? 0;
  if (s.props[tileIdx].owner >= 0 || p.cash < price) return false;
  p.cash -= price;
  s.props[tileIdx].owner = pid;
  log(s, `${p.name} اشترى ${TILES[tileIdx].name} بـ $${price}`);
  const set = TILES[tileIdx].set;
  if (set && ownsFullSet(s, pid, set)) log(s, `${p.name} أكمل مجموعة ${SETS[set].label} كلها`);
  return true;
}

// دفع مبلغ: لو الفلوس مكفتش الرصيد بيبقى سالب عادي، مفيش كارت إفلاس
// ولا إخراج تلقائي. وهو سالب ميقدرش يرمي النرد، بس يقدر يبيع بلد للبنك،
// ينزّل بيت، يعمل ديل (يبيع بلده لحد أو حد يسلفه)، أو ينسحب بنفسه.
export function pay(s: GameState, pid: number, amount: number, to: number, why: string) {
  if (amount <= 0) return;
  const wasNegative = s.players[pid].cash < 0;
  s.players[pid].cash -= amount;
  if (to >= 0) s.players[to].cash += amount;
  log(s, `${s.players[pid].name} دفع $${amount} ${why}`);
  if (s.players[pid].cash < 0 && s.players[pid].alive) {
    s.debtTo = to;
    if (!wasNegative) {
      log(s, `${s.players[pid].name} رصيده بقى بالسالب ($${s.players[pid].cash})، مش هيلعب لحد ما يرجع موجب`);
    }
  }
}

// انسحاب اختياري وهو سالب: بيطلع من اللعبة وبلاده بتروح للي ليه الدين (أو البنك)
export function surrender(s: GameState, pid: number) {
  const p = s.players[pid];
  if (!p.alive) return;
  p.alive = false;
  s.props.forEach((pr) => {
    if (pr.owner === pid) {
      pr.owner = s.debtTo >= 0 && s.debtTo !== pid && s.players[s.debtTo].alive ? s.debtTo : -1;
      pr.houses = 0;
    }
  });
  log(s, `${p.name} انسحب وطلع من اللعبة`);
  const alive = s.players.filter((x) => x.alive);
  if (alive.length === 1) {
    s.winner = alive[0].id;
    s.phase = "over";
    log(s, `الفايز هو ${alive[0].name}`);
  }
}

const TREASURE = [
  { text: "لقى محفظة فيها فلوس", cash: 200 }, { text: "شغل كسب معاه", cash: 150 },
  { text: "البنك رجعله فلوس", cash: 100 }, { text: "دفع تصليحات", cash: -80 },
  { text: "كل لاعب يديله $20", collectEach: 20 }, { text: "دفع لكل لاعب $30", payEach: 30 },
];
const SURPRISE = [
  { text: "استثمار جاب فلوس", cash: 150 }, { text: "دفع مخالفة", cash: -60 },
  { text: "روح القاهرة على طول", moveTo: 9 }, { text: "ارجع 3 خطوات", back: 3 },
  { text: "روح مطار القاهرة", moveTo: 5 }, { text: "روح السجن", prison: true },
  { text: "روح البداية على طول", moveTo: 0 },
];
type Card = { text: string; cash?: number; moveTo?: number; back?: number; prison?: boolean; collectEach?: number; payEach?: number };

export function drawCard(s: GameState, pid: number, kind: "treasure" | "surprise", rng = Math.random): Card {
  const deck: Card[] = kind === "treasure" ? TREASURE : SURPRISE;
  const card = deck[Math.floor(rng() * deck.length)];
  const p = s.players[pid];
  log(s, `${p.name}: ${card.text}${card.cash ? ` (${card.cash > 0 ? "+" : ""}$${card.cash})` : ""}`);
  if (card.cash) {
    if (card.cash > 0) p.cash += card.cash;
    else pay(s, pid, -card.cash, -1, "للكارت");
  }
  if (card.collectEach) {
    s.players.forEach((x) => {
      if (x.alive && x.id !== pid) pay(s, x.id, card.collectEach!, pid, `لـ${p.name} (كارت)`);
    });
  }
  if (card.payEach) {
    s.players.forEach((x) => {
      if (x.alive && x.id !== pid) pay(s, pid, card.payEach!, x.id, `لـ${x.name} (كارت)`);
    });
  }
  if (card.moveTo !== undefined) {
    const from = p.pos;
    p.pos = card.moveTo;
    // كارت حرّكه ولفّ وعدّى على البداية (مثلًا كان في الصين وراح مصر) ياخد $200،
    // ولو وقف على البداية بالظبط ياخد $300 زي النرد
    if (card.moveTo === 0 && from !== 0) {
      p.cash += 300;
      log(s, `${p.name} وقف على البداية +$300`);
    } else if (card.moveTo < from) {
      p.cash += 200;
      log(s, `${p.name} عدّى البداية +$200`);
    }
  }
  if (card.back) p.pos = (p.pos - card.back + 40) % 40; // الرجوع لورا مفيهوش فلوس بداية
  if (card.prison) { p.pos = POS.prison; p.prison = 2; } // السجن مفيهوش فلوس بداية
  return card;
}

// نتيجة الوقوف على خانة بعد الحركة
export type LandResult = "end" | "buyPrompt";
export function resolveLanding(s: GameState, pid: number, diceTotal: number, rng = Math.random): LandResult {
  const p = s.players[pid], t = TILES[p.pos], pr = s.props[p.pos];
  if (p.pos === POS.goPrison) {
    p.pos = POS.prison; p.prison = 2;
    log(s, `${p.name} راح السجن`);
    return "end";
  }
  if (p.pos === POS.vacation) {
    p.skip = 1;
    log(s, `${p.name} في إجازة، هيضيع دور`);
    return "end";
  }
  if (t.kind === "tax") {
    const amount = t.taxPercent ? Math.round(Math.max(p.cash, 0) * t.taxPercent / 100) : (t.taxFlat ?? 0);
    pay(s, pid, amount, -1, "ضريبة");
    return "end";
  }
  if (t.kind === "treasure" || t.kind === "surprise") {
    drawCard(s, pid, t.kind, rng);
    if (p.cash < 0) return "end"; // سالب: مفيش شراء، يقف لحد ما يرجع موجب
    if (TILES[p.pos].price && s.props[p.pos].owner === -1) return "buyPrompt";
    if (TILES[p.pos].price && s.props[p.pos].owner >= 0 && s.props[p.pos].owner !== pid) {
      pay(s, pid, rentOf(s, p.pos, diceTotal), s.props[p.pos].owner, `إيجار في ${TILES[p.pos].name}`);
    }
    return "end";
  }
  if (t.price && pr.owner === -1) return "buyPrompt";
  if (t.price && pr.owner >= 0 && pr.owner !== pid) {
    // إيجار عادي حتى لو صاحب البلد في السجن
    pay(s, pid, rentOf(s, p.pos, diceTotal), pr.owner, `إيجار في ${t.name}`);
    return "end";
  }
  return "end";
}

// الرفض = تعدي على طول، مفيش مزاد
export function declineBuy(s: GameState, pid: number) {
  log(s, `${s.players[pid].name} عدّى ${TILES[s.players[pid].pos].name}`);
}

export function tradeValue(s: GameState, props: number[], cash: number, forPlayer: number): number {
  let v = cash;
  for (const i of props) {
    const t = TILES[i];
    let pv = t.price ?? 0;
    if (t.set) {
      const mine = setTiles(t.set).filter(({ i: j }) => s.props[j].owner === forPlayer).length;
      const total = setTiles(t.set).length;
      if (mine === total - 1) pv *= 1.9;
      else if (mine > 0) pv *= 1.3;
    }
    v += pv;
  }
  return v;
}
export function executeTrade(s: GameState, offer: TradeOffer): boolean {
  const a = s.players[offer.from], b = s.players[offer.to];
  if (!a?.alive || !b?.alive) return false;
  // السالب يقدر يستلم فلوس (سلفة) أو يبيع بلده مقابل فلوس،
  // بس محدش يدفع فلوس أكتر من اللي معاه
  if (offer.giveCash > 0 && a.cash < offer.giveCash) return false;
  if (offer.getCash > 0 && b.cash < offer.getCash) return false;
  if (!offer.giveProps.every((i) => s.props[i].owner === offer.from)) return false;
  if (!offer.getProps.every((i) => s.props[i].owner === offer.to)) return false;
  a.cash += offer.getCash - offer.giveCash;
  b.cash += offer.giveCash - offer.getCash;
  offer.giveProps.forEach((i) => { s.props[i].owner = offer.to; s.props[i].houses = 0; });
  offer.getProps.forEach((i) => { s.props[i].owner = offer.from; s.props[i].houses = 0; });
  log(s, `${a.name} و${b.name} عملوا ديل`);
  for (const p of [a, b]) {
    for (const set of Object.keys(SETS) as SetId[]) {
      if (ownsFullSet(s, p.id, set)) log(s, `${p.name} أكمل مجموعة ${SETS[set].label} كلها`);
    }
  }
  return true;
}

export function nextTurn(s: GameState) {
  if (s.phase === "over") return;
  s.doubles = 0;
  do { s.turn = (s.turn + 1) % s.players.length; } while (!s.players[s.turn].alive);
  s.phase = "roll";
}
