import { describe, it, expect } from "vitest";
import {
  createGame, DEFAULT_SETTINGS, rentOf, buy, mortgage, unmortgage, mortgageValue,
  unmortgageCost, canBuild, build, pay, declareBankrupt, bailOut, resolveLanding,
  declineBuy, placeBid, closeAuction, executeTrade,
} from "./engine";
import { botAcceptsTrade } from "./bots";

const mk = (settings = {}) =>
  createGame(
    [{ name: "أ", bot: false }, { name: "ب", bot: true }, { name: "ج", bot: true }],
    { ...DEFAULT_SETTINGS, randomizeOrder: false, ...settings },
  );
// indices: 6 Alexandria,7 Giza,9 Cairo (EG) · 5/15/25/35 airports · 12/27 utilities

describe("rent", () => {
  it("airport rent scales 25/50/100/200", () => {
    const s = mk();
    buy(s, 0, 5); expect(rentOf(s, 5, 7)).toBe(25);
    buy(s, 0, 15); expect(rentOf(s, 5, 7)).toBe(50);
    buy(s, 0, 25); buy(s, 0, 35); expect(rentOf(s, 5, 7)).toBe(200);
  });
  it("utility rent is 4x then 10x dice", () => {
    const s = mk();
    buy(s, 0, 12); expect(rentOf(s, 12, 9)).toBe(36);
    buy(s, 0, 27); expect(rentOf(s, 12, 9)).toBe(90);
  });
  it("full set doubles base rent when setting on, not when off", () => {
    const s = mk();
    buy(s, 0, 6); buy(s, 0, 7); buy(s, 0, 9);
    expect(rentOf(s, 9, 7)).toBe(16);
    const s2 = mk({ doubleRentFullSet: false });
    buy(s2, 0, 6); buy(s2, 0, 7); buy(s2, 0, 9);
    expect(rentOf(s2, 9, 7)).toBe(8);
  });
  it("owner in prison still collects rent", () => {
    const s = mk();
    buy(s, 0, 9);
    s.players[0].prison = 2; s.players[0].pos = 10;
    s.players[1].pos = 9;
    const before = s.players[0].cash;
    resolveLanding(s, 1, 7);
    expect(s.players[0].cash).toBe(before + 8);
  });
  it("houses raise rent", () => {
    const s = mk();
    buy(s, 0, 6); buy(s, 0, 7); buy(s, 0, 9);
    build(s, 0, 9);
    expect(rentOf(s, 9, 7)).toBe(40);
  });
});

describe("building", () => {
  it("needs full set and even build", () => {
    const s = mk();
    buy(s, 0, 9);
    expect(canBuild(s, 0, 9)).toBe(false);
    buy(s, 0, 6); buy(s, 0, 7);
    expect(build(s, 0, 9)).toBe(true);
    expect(canBuild(s, 0, 9)).toBe(false); // even build: others first
    expect(build(s, 0, 6)).toBe(true);
    expect(build(s, 0, 7)).toBe(true);
    expect(canBuild(s, 0, 9)).toBe(true);
  });
});

describe("mortgage", () => {
  it("half price, unmortgage at 110%, no rent while mortgaged", () => {
    const s = mk();
    buy(s, 0, 9);
    const cash = s.players[0].cash;
    expect(mortgageValue(9)).toBe(60);
    expect(mortgage(s, 0, 9)).toBe(true);
    expect(s.players[0].cash).toBe(cash + 60);
    expect(rentOf(s, 9, 7)).toBe(0);
    expect(unmortgageCost(9)).toBe(66);
    expect(unmortgage(s, 0, 9)).toBe(true);
    expect(s.players[0].cash).toBe(cash - 6);
  });
});

describe("debt, bailout, bankruptcy", () => {
  it("paying beyond cash enters debt; bailout rescues", () => {
    const s = mk();
    s.players[1].cash = 30;
    pay(s, 1, 100, 0, "إيجار");
    expect(s.phase).toBe("debt");
    expect(bailOut(s, 0, 1)).toBe(true);
    expect(s.players[1].cash).toBe(50);
    expect(s.phase).toBe("roll");
  });
  it("bankruptcy transfers properties to creditor and last standing wins", () => {
    const s = mk();
    buy(s, 1, 9);
    s.players[1].cash = 10;
    pay(s, 1, 100, 0, "إيجار");
    declareBankrupt(s, 1);
    expect(s.players[1].alive).toBe(false);
    expect(s.props[9].owner).toBe(0);
    s.players[2].cash = 0;
    pay(s, 2, 50, 0, "إيجار");
    declareBankrupt(s, 2);
    expect(s.phase).toBe("over");
    expect(s.winner).toBe(0);
  });
});

describe("auction & trade", () => {
  it("declining starts auction, highest bid wins", () => {
    const s = mk();
    s.players[0].pos = 9;
    expect(declineBuy(s, 0)).toBe("auction");
    expect(placeBid(s, 1, 50)).toBe(true);
    expect(placeBid(s, 2, 40)).toBe(false);
    expect(placeBid(s, 2, 90)).toBe(true);
    closeAuction(s);
    expect(s.props[9].owner).toBe(2);
  });
  it("trade swaps cash and properties; bot rejects bad deal", () => {
    const s = mk();
    buy(s, 0, 6); buy(s, 1, 9);
    const offer = { from: 0, to: 1, giveCash: 0, getCash: 0, giveProps: [6], getProps: [9] };
    expect(botAcceptsTrade(s, offer)).toBe(false); // 100 for 120
    expect(executeTrade(s, { ...offer, giveCash: 60 })).toBe(true);
    expect(s.props[6].owner).toBe(1);
    expect(s.props[9].owner).toBe(0);
  });
});

describe("landing rules", () => {
  it("vacation collects pot and skips a turn", () => {
    const s = mk();
    s.vacationPot = 145;
    s.players[0].pos = 20;
    resolveLanding(s, 0, 7);
    expect(s.players[0].cash).toBe(2000 + 145);
    expect(s.players[0].skip).toBe(1);
    expect(s.vacationPot).toBe(0);
  });
  it("tax goes to vacation pot when setting on", () => {
    const s = mk();
    s.players[0].pos = 38;
    resolveLanding(s, 0, 7);
    expect(s.vacationPot).toBe(75);
    expect(s.players[0].cash).toBe(1925);
  });
  it("go to prison tile sends to prison", () => {
    const s = mk();
    s.players[0].pos = 30;
    resolveLanding(s, 0, 7);
    expect(s.players[0].pos).toBe(10);
    expect(s.players[0].prison).toBe(2);
  });
});

import { nextTurn, cur } from "./engine";
import { botWantsBuy, botDevelop, botRaiseCash } from "./bots";
import { declineBuy as decline2, closeAuction as close2 } from "./engine";

describe("full bot game simulation", () => {
  it("plays 400 turns without crashing and money moves", () => {
    let seed = 42;
    const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const s = createGame(
      [{ name: "أ", bot: true }, { name: "ب", bot: true }, { name: "ج", bot: true }, { name: "د", bot: true }],
      { ...DEFAULT_SETTINGS, randomizeOrder: false },
    );
    for (let turnN = 0; turnN < 400 && s.phase !== "over"; turnN++) {
      const p = cur(s);
      if (!p.alive) { nextTurn(s); continue; }
      if (p.skip > 0) { p.skip--; nextTurn(s); continue; }
      const d1 = 1 + Math.floor(rng() * 6), d2 = 1 + Math.floor(rng() * 6);
      if (p.prison > 0) {
        if (d1 === d2) p.prison = 0; else { p.prison--; nextTurn(s); continue; }
      }
      const raw = p.pos + d1 + d2;
      p.pos = raw % 40;
      if (raw >= 40 && p.pos !== 0) p.cash += 200;
      if (p.pos === 0) p.cash += 300;
      const res = resolveLanding(s, p.id, d1 + d2, rng);
      if (res === "buyPrompt") {
        if (botWantsBuy(s, p.id, p.pos)) buy(s, p.id, p.pos);
        else if (decline2(s, p.id) === "auction") {
          // أعلى بوت يزايد مرة واحدة
          const bidder = s.players.find((x) => x.alive && x.id !== p.id && x.cash > 120);
          if (bidder) placeBid(s, bidder.id, 80);
          close2(s);
        }
      }
      if (s.phase === "debt") {
        botRaiseCash(s, p.id);
        if (p.cash < 0) declareBankrupt(s, p.id);
        else s.phase = "roll";
      }
      if (p.alive) botDevelop(s, p.id);
      if ((s.phase as string) !== "over") nextTurn(s);
    }
    const owned = s.props.filter((pr) => pr.owner >= 0).length;
    expect(owned).toBeGreaterThan(5);
    expect(s.log.length).toBeGreaterThan(10);
  });
});
