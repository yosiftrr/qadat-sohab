import { TILES, SETS, POS, AIRPORT_RENT, HOUSE_MULT, type SetId } from "./board";

export interface Settings {
  privateRoom: boolean;
  botsFill: boolean;
  doubleRentFullSet: boolean;
  vacationCash: boolean;
  auction: boolean;
  mortgage: boolean;
  evenBuild: boolean;
  startingCash: number;
  randomizeOrder: boolean;
  maxPlayers: number;
}
export const DEFAULT_SETTINGS: Settings = {
  privateRoom: true, botsFill: true, doubleRentFullSet: true, vacationCash: true,
  auction: true, mortgage: true, evenBuild: true, startingCash: 2000,
  randomizeOrder: true, maxPlayers: 4,
};

export interface Player {
  id: number; name: string; color: string; bot: boolean;
  cash: number; pos: number; alive: boolean; prison: number; skip: number; disconnected: boolean;
}
export interface PropState { owner: number; houses: number; mortgaged: boolean }
export type Phase = "roll" | "buy" | "auction" | "debt" | "over";

export interface Auction { tile: number; bid: number; leader: number; endsAt: number }
export interface TradeOffer {
  from: number; to: number; giveCash: number; getCash: number; giveProps: number[]; getProps: number[];
}

export interface GameState {
  settings: Settings;
  players: Player[];
  props: PropState[];
  turn: number;
  phase: Phase;
  doubles: number;
  lastDice: [number, number];
  vacationPot: number;
  auction: Auction | null;
  debtTo: number; // creditor player id or -1 bank
  winner: number;
  log: string[];
}

export const PLAYER_COLORS = ["#FF6B57", "#00B8A9", "#FFC312", "#7C6BD9", "#3DDC97"];
export const BOT_NAMES = ["عمر", "كريم", "نور", "سارة", "حسن"];

export function createGame(names: { name: string; bot: boolean }[], settings: Settings, rng = Math.random): GameState {
  const order = names.map((_, i) => i);
  if (settings.randomizeOrder) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  const players: Player[] = order.map((src, id) => ({
    id, name: names[src].name, bot: names[src].bot,
    color: PLAYER_COLORS[src % PLAYER_COLORS.length],
    cash: settings.startingCash, pos: 0, alive: true, prison: 0, skip: 0, disconnected: false,
  }));
  return {
    settings, players,
    props: TILES.map(() => ({ owner: -1, houses: 0, mortgaged: false })),
    turn: 0, phase: "roll", doubles: 0, lastDice: [5, 3], vacationPot: 0,
    auction: null, debtTo: -1, winner: -1,
    log: [`اللعبة بدأت، كل واحد معاه $${settings.startingCash.toLocaleString()}`],
  };
}

export const clone = (s: GameState): GameState => structuredClone(s);
export function log(s: GameState, msg: string) { s.log = [msg, ...s.log].slice(0, 60); }
export const cur = (s: GameState) => s.players[s.turn];
export const ownedBy = (s: GameState, pid: number) =>
  TILES.map((t, i) => ({ t, i })).filter(({ i }) => s.props[i].owner === pid);
export const setTiles = (set: SetId) => TILES.map((t, i) => ({ t, i })).filter(({ t }) => t.set === set);
export const ownsFullSet = (s: GameState, pid: number, set: SetId) =>
  setTiles(set).every(({ i }) => s.props[i].owner === pid);

export function rentOf(s: GameState, tileIdx: number, diceTotal: number): number {
  const t = TILES[tileIdx], p = s.props[tileIdx];
  if (p.owner < 0 || p.mortgaged) return 0;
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
  if (s.settings.doubleRentFullSet && ownsFullSet(s, p.owner, t.set)) return t.rent * 2;
  return t.rent;
}

export const buildCost = (tileIdx: number) => {
  const set = TILES[tileIdx].set;
  return set ? SETS[set].buildCost : 0;
};
export const mortgageValue = (tileIdx: number) => Math.floor((TILES[tileIdx].price ?? 0) / 2);
export const unmortgageCost = (tileIdx: number) => Math.ceil(mortgageValue(tileIdx) * 1.1);

export function canBuild(s: GameState, pid: number, tileIdx: number): boolean {
  const t = TILES[tileIdx], p = s.props[tileIdx];
  if (!t.set || p.owner !== pid || p.houses >= 5 || p.mortgaged) return false;
  if (!ownsFullSet(s, pid, t.set)) return false;
  if (s.players[pid].cash < buildCost(tileIdx)) return false;
  if (s.settings.evenBuild) {
    const min = Math.min(...setTiles(t.set).map(({ i }) => s.props[i].houses));
    if (p.houses > min) return false;
  }
  return true;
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
export function mortgage(s: GameState, pid: number, tileIdx: number): boolean {
  const p = s.props[tileIdx];
  if (!s.settings.mortgage || p.owner !== pid || p.mortgaged || p.houses > 0) return false;
  p.mortgaged = true;
  s.players[pid].cash += mortgageValue(tileIdx);
  log(s, `${s.players[pid].name} رهن ${TILES[tileIdx].name} وخد $${mortgageValue(tileIdx)}`);
  return true;
}
export function unmortgage(s: GameState, pid: number, tileIdx: number): boolean {
  const p = s.props[tileIdx], cost = unmortgageCost(tileIdx);
  if (p.owner !== pid || !p.mortgaged || s.players[pid].cash < cost) return false;
  p.mortgaged = false;
  s.players[pid].cash -= cost;
  log(s, `${s.players[pid].name} فك رهن ${TILES[tileIdx].name} بـ $${cost}`);
  return true;
}

export function buy(s: GameState, pid: number, tileIdx: number, price = TILES[tileIdx].price ?? 0): boolean {
  const p = s.players[pid];
  if (s.props[tileIdx].owner >= 0 || p.cash < price) return false;
  p.cash -= price;
  s.props[tileIdx].owner = pid;
  log(s, `${p.name} اشترى ${TILES[tileIdx].name} بـ $${price}`);
  return true;
}

// دفع مبلغ؛ لو الفلوس بقت سالبة بيدخل مرحلة الدين (إنقاذ/رهن/إفلاس)
export function pay(s: GameState, pid: number, amount: number, to: number, why: string) {
  if (amount <= 0) return;
  s.players[pid].cash -= amount;
  if (to >= 0) s.players[to].cash += amount;
  log(s, `${s.players[pid].name} دفع $${amount} ${why}`);
  if (s.players[pid].cash < 0 && s.players[pid].alive) {
    s.phase = "debt";
    s.debtTo = to;
    log(s, `${s.players[pid].name} فلوسه خلصت، يا حد ينقذه يا يفلس`);
  }
}

export function bailOut(s: GameState, savior: number, pid: number): boolean {
  const need = -s.players[pid].cash + 50;
  if (s.players[savior].cash < need) return false;
  s.players[savior].cash -= need;
  s.players[pid].cash += need;
  log(s, `${s.players[savior].name} أنقذ ${s.players[pid].name} واداله $${need}`);
  if (s.phase === "debt") s.phase = "roll";
  return true;
}

export function declareBankrupt(s: GameState, pid: number) {
  const p = s.players[pid];
  p.alive = false;
  s.props.forEach((pr) => {
    if (pr.owner === pid) {
      pr.owner = s.debtTo >= 0 && s.players[s.debtTo].alive ? s.debtTo : -1;
      pr.houses = 0;
      if (pr.owner === -1) pr.mortgaged = false;
    }
  });
  log(s, `${p.name} فلس وطلع من اللعبة`);
  const alive = s.players.filter((x) => x.alive);
  if (alive.length === 1) {
    s.winner = alive[0].id;
    s.phase = "over";
    log(s, `الفايز هو ${alive[0].name}`);
  } else {
    s.phase = "roll";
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
  { text: "عدّي على البداية وخد $200", moveTo: 0, cash: 200 },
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
  if (card.collectEach) s.players.forEach((x) => { if (x.alive && x.id !== pid) { x.cash -= card.collectEach!; p.cash += card.collectEach!; } });
  if (card.payEach) s.players.forEach((x) => { if (x.alive && x.id !== pid) { x.cash += card.payEach!; p.cash -= card.payEach!; } });
  if (card.moveTo !== undefined) p.pos = card.moveTo;
  if (card.back) p.pos = (p.pos - card.back + 40) % 40;
  if (card.prison) { p.pos = POS.prison; p.prison = 2; }
  return card;
}

// نتيجة الوقوف على خانة بعد الحركة. بترجع إيه المطلوب من الواجهة.
export type LandResult = "end" | "buyPrompt" | "auction" | "debt";
export function resolveLanding(s: GameState, pid: number, diceTotal: number, rng = Math.random): LandResult {
  const p = s.players[pid], t = TILES[p.pos], pr = s.props[p.pos];
  if (p.pos === POS.goPrison) {
    p.pos = POS.prison; p.prison = 2;
    log(s, `${p.name} راح السجن`);
    return "end";
  }
  if (p.pos === POS.vacation) {
    if (s.settings.vacationCash && s.vacationPot > 0) {
      p.cash += s.vacationPot;
      log(s, `${p.name} خد فلوس الإجازة $${s.vacationPot}`);
      s.vacationPot = 0;
    }
    p.skip = 1;
    log(s, `${p.name} في إجازة، هيضيع دور`);
    return "end";
  }
  if (t.kind === "tax") {
    const amount = t.taxPercent ? Math.round(Math.max(p.cash, 0) * t.taxPercent / 100) : (t.taxFlat ?? 0);
    if (s.settings.vacationCash) s.vacationPot += amount;
    pay(s, pid, amount, -1, "ضريبة");
    return (s.phase as Phase) === "debt" ? "debt" : "end";
  }
  if (t.kind === "treasure" || t.kind === "surprise") {
    drawCard(s, pid, t.kind, rng);
    if ((s.phase as Phase) === "debt") return "debt";
    // كارت حرّكه لخانة تانية؟ نحل الخانة الجديدة مرة واحدة
    if (TILES[p.pos].price && s.props[p.pos].owner === -1) return "buyPrompt";
    if (TILES[p.pos].price && s.props[p.pos].owner >= 0 && s.props[p.pos].owner !== pid) {
      pay(s, pid, rentOf(s, p.pos, diceTotal), s.props[p.pos].owner, `إيجار في ${TILES[p.pos].name}`);
      return (s.phase as Phase) === "debt" ? "debt" : "end";
    }
    return "end";
  }
  if (t.price && pr.owner === -1) return "buyPrompt";
  if (t.price && pr.owner >= 0 && pr.owner !== pid) {
    // إيجار عادي حتى لو صاحب البلد في السجن
    pay(s, pid, rentOf(s, p.pos, diceTotal), pr.owner, `إيجار في ${t.name}`);
    return (s.phase as Phase) === "debt" ? "debt" : "end";
  }
  return "end";
}

export function declineBuy(s: GameState, pid: number): LandResult {
  const tile = s.players[pid].pos;
  log(s, `${s.players[pid].name} عدّى ${TILES[tile].name}`);
  if (s.settings.auction) {
    s.auction = { tile, bid: 0, leader: -1, endsAt: Date.now() + 10000 };
    s.phase = "auction";
    log(s, `مزاد على ${TILES[tile].name} بدأ`);
    return "auction";
  }
  return "end";
}
export function placeBid(s: GameState, pid: number, amount: number): boolean {
  const a = s.auction;
  if (!a || amount <= a.bid || s.players[pid].cash < amount || !s.players[pid].alive) return false;
  a.bid = amount; a.leader = pid;
  a.endsAt = Math.max(a.endsAt, Date.now() + 3000);
  log(s, `${s.players[pid].name} زايد بـ $${amount}`);
  return true;
}
export function closeAuction(s: GameState) {
  const a = s.auction;
  if (!a) return;
  if (a.leader >= 0) buy(s, a.leader, a.tile, a.bid);
  else log(s, `محدش اشترى ${TILES[a.tile].name} في المزاد`);
  s.auction = null;
  if (s.phase === "auction") s.phase = "roll";
}

export function tradeValue(s: GameState, props: number[], cash: number, forPlayer: number): number {
  let v = cash;
  for (const i of props) {
    const t = TILES[i];
    let pv = t.price ?? 0;
    if (t.set) {
      const mine = setTiles(t.set).filter(({ i: j }) => s.props[j].owner === forPlayer).length;
      const total = setTiles(t.set).length;
      if (mine === total - 1) pv *= 1.9; // بيكمل المجموعة
      else if (mine > 0) pv *= 1.3;
    }
    if (s.props[i].mortgaged) pv *= 0.55;
    v += pv;
  }
  return v;
}
export function executeTrade(s: GameState, offer: TradeOffer): boolean {
  const a = s.players[offer.from], b = s.players[offer.to];
  if (a.cash < offer.giveCash || b.cash < offer.getCash) return false;
  if (!offer.giveProps.every((i) => s.props[i].owner === offer.from)) return false;
  if (!offer.getProps.every((i) => s.props[i].owner === offer.to)) return false;
  a.cash += offer.getCash - offer.giveCash;
  b.cash += offer.giveCash - offer.getCash;
  offer.giveProps.forEach((i) => { s.props[i].owner = offer.to; s.props[i].houses = 0; });
  offer.getProps.forEach((i) => { s.props[i].owner = offer.from; s.props[i].houses = 0; });
  log(s, `${a.name} و${b.name} عملوا تريد`);
  return true;
}

export function nextTurn(s: GameState) {
  if (s.phase === "over") return;
  s.doubles = 0;
  do { s.turn = (s.turn + 1) % s.players.length; } while (!s.players[s.turn].alive);
  s.phase = "roll";
}

export function netWorth(s: GameState, pid: number): number {
  return s.players[pid].cash + ownedBy(s, pid).reduce((sum, { t, i }) =>
    sum + (s.props[i].mortgaged ? mortgageValue(i) : (t.price ?? 0)) + s.props[i].houses * buildCost(i), 0);
}
