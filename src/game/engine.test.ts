import { describe, it, expect } from "vitest";
import {
  createGame, STARTING_CASH, rentOf, buy, canBuild, build, pay, declareBankrupt,
  bailOut, resolveLanding, declineBuy, executeTrade, nextTurn, cur, nextRentOf, sellProperty, sellValue,
} from "./engine";
import { botAcceptsTrade, botWantsBuy, botDevelop, botSellHouses } from "./bots";

const mk = () =>
  createGame(
    [
      { name: "أ", bot: false, key: "a" },
      { name: "ب", bot: true, key: "bot-0" },
      { name: "ج", bot: true, key: "bot-1" },
    ],
    Math.random,
    false,
  );
// indices: 6 Alexandria,7 Giza,9 Cairo (EG) · 5/15/25/35 airports · 12/27 utilities

describe("fixed normal rules", () => {
  it("starting cash is fixed at $2,000", () => {
    const s = mk();
    expect(STARTING_CASH).toBe(2000);
    expect(s.players.every((p) => p.cash === 2000)).toBe(true);
  });
  it("declining a buy just passes, no auction", () => {
    const s = mk();
    s.players[0].pos = 9;
    declineBuy(s, 0);
    expect(s.props[9].owner).toBe(-1);
    expect(s.phase).toBe("roll");
  });
  it("full set does NOT double base rent", () => {
    const s = mk();
    buy(s, 0, 6); buy(s, 0, 7); buy(s, 0, 9);
    expect(rentOf(s, 9, 7)).toBe(8);
  });
  it("vacation only skips a turn, taxes do not collect anywhere", () => {
    const s = mk();
    s.players[0].pos = 38;
    resolveLanding(s, 0, 7);
    expect(s.players[0].cash).toBe(1925);
    s.players[0].pos = 20;
    resolveLanding(s, 0, 7);
    expect(s.players[0].cash).toBe(1925);
    expect(s.players[0].skip).toBe(1);
  });
});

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
    expect(canBuild(s, 0, 9)).toBe(false);
    expect(build(s, 0, 6)).toBe(true);
    expect(build(s, 0, 7)).toBe(true);
    expect(canBuild(s, 0, 9)).toBe(true);
  });
  it("sell a property or utility back to the bank for half price", () => {
    const s = mk();
    buy(s, 0, 27); // شركة المية $150
    const before = s.players[0].cash;
    expect(sellValue(s, 27)).toBe(75);
    expect(sellProperty(s, 1, 27)).toBe(false); // مش بتاعته
    expect(sellProperty(s, 0, 27)).toBe(true);
    expect(s.players[0].cash).toBe(before + 75);
    expect(s.props[27].owner).toBe(-1);
    expect(s.log[0]).toContain("باع شركة المية للبنك");
  });
  it("selling a developed city refunds half the houses too and clears debt", () => {
    const s = mk();
    buy(s, 0, 6); buy(s, 0, 7); buy(s, 0, 9);
    build(s, 0, 9); // house $50
    expect(sellValue(s, 9)).toBe(60 + 25);
    s.players[0].cash = -10; s.phase = "debt";
    expect(sellProperty(s, 0, 9)).toBe(true);
    expect(s.props[9]).toEqual({ owner: -1, houses: 0 });
    expect(s.players[0].cash).toBe(75);
    expect(s.phase).toBe("end");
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
    expect(s.phase).toBe("end"); // بعد الإنقاذ يروح لمرحلة إنهاء اللعب
  });
  it("bot sells houses to cover debt instead of mortgage", () => {
    const s = mk();
    buy(s, 1, 6); buy(s, 1, 7); buy(s, 1, 9);
    build(s, 1, 9); build(s, 1, 6);
    s.players[1].cash = -40;
    botSellHouses(s, 1);
    expect(s.players[1].cash).toBeGreaterThanOrEqual(0);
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

describe("trade", () => {
  it("trade swaps cash and properties; bot rejects bad deal", () => {
    const s = mk();
    buy(s, 0, 6); buy(s, 1, 9);
    const offer = { from: 0, to: 1, giveCash: 0, getCash: 0, giveProps: [6], getProps: [9] };
    expect(botAcceptsTrade(s, offer)).toBe(false);
    expect(executeTrade(s, { ...offer, giveCash: 60 })).toBe(true);
    expect(s.props[6].owner).toBe(1);
    expect(s.props[9].owner).toBe(0);
  });
});

describe("landing rules", () => {
  it("go to prison tile sends to prison", () => {
    const s = mk();
    s.players[0].pos = 30;
    resolveLanding(s, 0, 7);
    expect(s.players[0].pos).toBe(10);
    expect(s.players[0].prison).toBe(2);
  });
});

describe("full bot game simulation", () => {
  it("plays 400 turns without crashing and money moves", () => {
    let seed = 42;
    const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const s = createGame(
      [0, 1, 2, 3].map((i) => ({ name: `بوت${i}`, bot: true, key: `bot-${i}` })),
      rng, false,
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
        else declineBuy(s, p.id);
      }
      if (s.phase === "debt") {
        botSellHouses(s, p.id);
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
  it("development is locked until the full set is owned, next rent is shown", () => {
    const s = mk();
    buy(s, 0, 9); buy(s, 0, 6); // Cairo + Alexandria, Giza missing
    expect(canBuild(s, 0, 9)).toBe(false);
    expect(build(s, 0, 9)).toBe(false);
    expect(nextRentOf(s, 9)).toBe(40); // rent 8 x5 with one house
    buy(s, 0, 7); // completes Egypt
    expect(s.log[0]).toContain("أكمل مجموعة مصر");
    expect(canBuild(s, 0, 9)).toBe(true);
  });
  it("sell a property or utility back to the bank for half price", () => {
    const s = mk();
    buy(s, 0, 27); // شركة المية $150
    const before = s.players[0].cash;
    expect(sellValue(s, 27)).toBe(75);
    expect(sellProperty(s, 1, 27)).toBe(false); // مش بتاعته
    expect(sellProperty(s, 0, 27)).toBe(true);
    expect(s.players[0].cash).toBe(before + 75);
    expect(s.props[27].owner).toBe(-1);
    expect(s.log[0]).toContain("باع شركة المية للبنك");
  });
  it("selling a developed city refunds half the houses too and clears debt", () => {
    const s = mk();
    buy(s, 0, 6); buy(s, 0, 7); buy(s, 0, 9);
    build(s, 0, 9); // house $50
    expect(sellValue(s, 9)).toBe(60 + 25);
    s.players[0].cash = -10; s.phase = "debt";
    expect(sellProperty(s, 0, 9)).toBe(true);
    expect(s.props[9]).toEqual({ owner: -1, houses: 0 });
    expect(s.players[0].cash).toBe(75);
    expect(s.phase).toBe("end");
  });
});
