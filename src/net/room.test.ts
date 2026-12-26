import { describe, it, expect } from "vitest";
import {
  makeRoomCode, normalizeCode, peerIdForCode, createRoom, joinRoom, setConnected,
  canStart, startSeats, backToWaiting, authorizeAction,
} from "./room";
import { createGame } from "../game/engine";

const admin = { key: "admin-key", name: "يوسف" };

describe("room code", () => {
  it("is 6 easy characters and maps to a peer id", () => {
    const code = makeRoomCode(() => 0.5);
    expect(code).toHaveLength(6);
    expect(peerIdForCode(code)).toBe(`qadat-sohab-${code}`);
    expect(normalizeCode(" ab-c123 ")).toBe("ABC123");
  });
});

describe("waiting room", () => {
  it("admin alone can start right away when bots are enabled, but not without bots", () => {
    expect(canStart(createRoom("ABC123", 4, true, admin), admin.key)).toBe(true);
    expect(canStart(createRoom("ABC123", 4, false, admin), admin.key)).toBe(false);
  });
  it("starts only by admin once at least 2 are in", () => {
    const room = createRoom("ABC123", 3, false, admin);
    expect(joinRoom(room, { key: "g1", name: "عمر" }).ok).toBe(true);
    expect(canStart(room, "g1")).toBe(false); // ضيف مش أدمن
    expect(canStart(room, admin.key)).toBe(true);
  });
  it("room closes at chosen capacity 2/3/4", () => {
    const room = createRoom("ABC123", 2, false, admin);
    expect(joinRoom(room, { key: "g1", name: "عمر" }).ok).toBe(true);
    const third = joinRoom(room, { key: "g2", name: "كريم" });
    expect(third.ok).toBe(false);
  });
  it("bots only fill empty seats at start when enabled, never for a solo admin", () => {
    const withBots = createRoom("ABC123", 4, true, admin);
    joinRoom(withBots, { key: "g1", name: "عمر" });
    const seats = startSeats(withBots, ["عمر", "كريم", "نور"]);
    expect(seats).toHaveLength(4);
    expect(seats.filter((s) => s.bot)).toHaveLength(2);
    const noBots = createRoom("ABC123", 4, false, admin);
    joinRoom(noBots, { key: "g1", name: "عمر" });
    expect(startSeats(noBots, ["عمر"])).toHaveLength(2);
  });
  it("disconnected guest rejoins the same seat by key or by name", () => {
    const room = createRoom("ABC123", 4, false, admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    setConnected(room, "g1", false);
    const back = joinRoom(room, { key: "new-key", name: "عمر" });
    expect(back).toEqual({ ok: true, rejoined: true });
    expect(room.members).toHaveLength(2);
    expect(room.members[1].connected).toBe(true);
  });
  it("new guests cannot join after the game started", () => {
    const room = createRoom("ABC123", 4, false, admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    room.phase = "playing";
    expect(joinRoom(room, { key: "late", name: "متأخر" }).ok).toBe(false);
    // بس اللي كان موجود ورجع يدخل عادي
    setConnected(room, "g1", false);
    expect(joinRoom(room, { key: "g1", name: "عمر" }).ok).toBe(true);
  });
  it("play again returns everyone to the same room waiting screen", () => {
    const room = createRoom("ABC123", 4, false, admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    room.phase = "playing";
    backToWaiting(room);
    expect(room.phase).toBe("waiting");
    expect(room.code).toBe("ABC123");
    expect(room.members.map((m) => m.name)).toEqual(["يوسف", "عمر"]);
    expect(canStart(room, admin.key)).toBe(true);
  });
});

describe("action authorization (host validates guests)", () => {
  const setup = () => {
    const room = createRoom("ABC123", 2, false, admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    room.phase = "playing";
    const game = createGame(
      [{ name: "يوسف", bot: false, key: admin.key }, { name: "عمر", bot: false, key: "g1" }],
      Math.random, false,
    );
    return { room, game };
  };
  it("only the turn owner can roll/buy/decline", () => {
    const { room, game } = setup();
    expect(authorizeAction(room, game, admin.key, { kind: "roll" })).toBe(true);
    expect(authorizeAction(room, game, "g1", { kind: "roll" })).toBe(false);
    game.phase = "buy";
    expect(authorizeAction(room, game, "g1", { kind: "buy" })).toBe(false);
    expect(authorizeAction(room, game, admin.key, { kind: "decline" })).toBe(true);
  });
  it("only the debtor can declare bankruptcy, others can bail", () => {
    const { room, game } = setup();
    game.phase = "debt";
    game.players[0].cash = -50;
    expect(authorizeAction(room, game, admin.key, { kind: "bankrupt" })).toBe(true);
    expect(authorizeAction(room, game, "g1", { kind: "bankrupt" })).toBe(false);
    expect(authorizeAction(room, game, "g1", { kind: "bail" })).toBe(true);
  });
  it("play again only after the game is over", () => {
    const { room, game } = setup();
    expect(authorizeAction(room, game, "g1", { kind: "playAgain" })).toBe(false);
    game.phase = "over";
    expect(authorizeAction(room, game, "g1", { kind: "playAgain" })).toBe(true);
  });
  it("strangers and disconnected members cannot act", () => {
    const { room, game } = setup();
    expect(authorizeAction(room, game, "stranger", { kind: "roll" })).toBe(false);
    setConnected(room, admin.key, false);
    expect(authorizeAction(room, game, admin.key, { kind: "roll" })).toBe(false);
  });
  it("end turn only for the current player in the end phase", () => {
    const { room, game } = setup();
    game.phase = "end";
    expect(authorizeAction(room, game, admin.key, { kind: "endTurn" })).toBe(true);
    expect(authorizeAction(room, game, "g1", { kind: "endTurn" })).toBe(false);
    game.phase = "roll";
    expect(authorizeAction(room, game, admin.key, { kind: "endTurn" })).toBe(false);
    // build/trade allowed in end phase
    game.phase = "end";
    game.props[9].owner = 0;
    expect(authorizeAction(room, game, admin.key, { kind: "build", tile: 9 })).toBe(true);
  });
  it("deal can be offered by anyone anytime, even off turn", () => {
    const { room, game } = setup();
    const offer = { to: 0, giveCash: 50, getCash: 0, giveProps: [], getProps: [] };
    expect(game.turn).toBe(0);
    expect(authorizeAction(room, game, "g1", { kind: "tradeOffer", offer })).toBe(true);
    game.phase = "buy";
    expect(authorizeAction(room, game, "g1", { kind: "tradeOffer", offer })).toBe(true);
    expect(authorizeAction(room, game, "g1", { kind: "tradeRespond", accept: true })).toBe(true);
  });
  it("sell property only by its owner on their turn", () => {
    const { room, game } = setup();
    game.props[27].owner = 0; // شركة المية بتاعة الأدمن ودوره
    expect(authorizeAction(room, game, admin.key, { kind: "sellProperty", tile: 27 })).toBe(true);
    expect(authorizeAction(room, game, "g1", { kind: "sellProperty", tile: 27 })).toBe(false);
    game.phase = "debt"; game.players[0].cash = -10;
    expect(authorizeAction(room, game, admin.key, { kind: "sellProperty", tile: 27 })).toBe(true);
    game.turn = 1; game.phase = "end";
    expect(authorizeAction(room, game, admin.key, { kind: "sellProperty", tile: 27 })).toBe(false);
  });
});
