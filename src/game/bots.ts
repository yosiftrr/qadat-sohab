import { TILES } from "./board";
import {
  type GameState, type TradeOffer, ownedBy, ownsFullSet, canBuild, build,
  tradeValue, mortgage, setTiles,
} from "./engine";

// قيمة البلد عند البوت: إكمال مجموعة أو منع غيره أهم من السعر
export function botValuation(s: GameState, pid: number, tileIdx: number): number {
  const t = TILES[tileIdx];
  let v = t.price ?? 0;
  if (t.set) {
    const total = setTiles(t.set).length;
    const mine = setTiles(t.set).filter(({ i }) => s.props[i].owner === pid).length;
    if (mine === total - 1) v *= 2.0;
    else if (mine > 0) v *= 1.35;
    const rivalNear = s.players.some((p) => p.alive && p.id !== pid &&
      setTiles(t.set!).filter(({ i }) => s.props[i].owner === p.id).length === total - 1);
    if (rivalNear) v *= 1.5;
  }
  if (t.kind === "airport") {
    const mine = TILES.filter((x, i) => x.kind === "airport" && s.props[i].owner === pid).length;
    v *= 1 + mine * 0.35;
  }
  return v;
}

export function botWantsBuy(s: GameState, pid: number, tileIdx: number): boolean {
  const p = s.players[pid], price = TILES[tileIdx].price ?? 0;
  const reserve = 180;
  if (p.cash - price < reserve && botValuation(s, pid, tileIdx) < price * 1.6) return false;
  return p.cash >= price;
}

export function botAuctionCap(s: GameState, pid: number, tileIdx: number): number {
  const p = s.players[pid];
  return Math.min(p.cash - 100, Math.round(botValuation(s, pid, tileIdx) * 0.95));
}

// البوت يبني لو معاه مجموعة كاملة وفلوس زيادة، ويرهن الأقل قيمة لو مزنوق
export function botDevelop(s: GameState, pid: number) {
  const p = s.players[pid];
  let guard = 0;
  while (p.cash > 420 && guard++ < 8) {
    const target = ownedBy(s, pid)
      .filter(({ i }) => canBuild(s, pid, i))
      .sort((a, b) => (b.t.rent ?? 0) - (a.t.rent ?? 0))[0];
    if (!target) break;
    if (!build(s, pid, target.i)) break;
  }
}

export function botRaiseCash(s: GameState, pid: number) {
  const p = s.players[pid];
  const candidates = ownedBy(s, pid)
    .filter(({ i }) => !s.props[i].mortgaged && s.props[i].houses === 0)
    .sort((a, b) => (a.t.price ?? 0) - (b.t.price ?? 0));
  for (const { i } of candidates) {
    if (p.cash >= 0) break;
    mortgage(s, pid, i);
  }
}

export function botAcceptsTrade(s: GameState, offer: TradeOffer): boolean {
  const bot = offer.to;
  const receives = tradeValue(s, offer.giveProps, offer.giveCash, bot);
  const gives = tradeValue(s, offer.getProps, offer.getCash, bot);
  // مايديش حد إكمال مجموعة بسعر رخيص
  return receives >= gives * 1.05;
}

export function botBailout(s: GameState, pid: number): number {
  // بوت غني ممكن ينقذ لو المبلغ صغير
  const need = -s.players[pid].cash + 50;
  const savior = s.players.find((p) => p.bot && p.alive && p.id !== pid && p.cash > need + 700);
  return savior ? savior.id : -1;
}
export { ownsFullSet };
