import { describe, it, expect } from "vitest";
import {
  makeRoomCode, normalizeCode, createRoom, joinRoom, setConnected,
  canStart, startSeats, backToWaiting, authorizeAction, setBotCount, maxBots, MAX_PLAYERS,
  cleanChatText, appendChatMessage, reviveChat, CHAT_MAX_LEN, CHAT_KEEP, type ChatMessage,
} from "./room";
import { createGame } from "../game/engine";

const admin = { key: "admin-key", name: "يوسف" };

describe("room code", () => {
  it("is 6 easy characters", () => {
    const code = makeRoomCode(() => 0.5);
    expect(code).toHaveLength(6);
    expect(normalizeCode(" ab-c123 ")).toBe("ABC123");
  });
});

describe("waiting room", () => {
  it("room is created with no chosen size and no bots by explicit default", () => {
    const room = createRoom("ABC123", admin);
    expect(room.botCount).toBe(0);
    expect(canStart(room, admin.key)).toBe(false); // لوحده ومن غير بوتس مينفعش
    expect(canStart(room, admin.key, 1)).toBe(true); // اختار بوت وقت البدء
  });
  it("anyone can join freely up to 4, the fifth is rejected clearly", () => {
    const room = createRoom("ABC123", admin);
    for (const [key, name] of [["g1", "عمر"], ["g2", "كريم"], ["g3", "نور"]]) {
      expect(joinRoom(room, { key, name }).ok).toBe(true);
    }
    expect(room.members).toHaveLength(MAX_PLAYERS);
    const fifth = joinRoom(room, { key: "g4", name: "سامي" });
    expect(fifth.ok).toBe(false);
    if (!fifth.ok) expect(fifth.reason).toContain("كاملة");
  });
  it("admin starts whenever ready, guests cannot, total must be at least 2", () => {
    const room = createRoom("ABC123", admin);
    expect(joinRoom(room, { key: "g1", name: "عمر" }).ok).toBe(true);
    expect(canStart(room, "g1")).toBe(false); // ضيف مش أدمن
    expect(canStart(room, admin.key)).toBe(true); // اتنين بشر، صفر بوتس
    expect(canStart(room, admin.key, 3)).toBe(false); // الإجمالي هيعدي 4
  });
  it("bot count is chosen at start time and clamps as humans join", () => {
    const room = createRoom("ABC123", admin);
    expect(maxBots(room)).toBe(3);
    expect(setBotCount(room, 3)).toBe(3);
    joinRoom(room, { key: "g1", name: "عمر" });
    expect(room.botCount).toBe(2); // دخل بشر، البوتس قلت لوحدها
    joinRoom(room, { key: "g2", name: "كريم" });
    joinRoom(room, { key: "g3", name: "نور" });
    expect(room.botCount).toBe(0);
    expect(setBotCount(room, 2)).toBe(0); // الأوضة كاملة بشر
  });
  it("seats are the connected humans plus exactly the chosen bots", () => {
    const room = createRoom("ABC123", admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    setBotCount(room, 2);
    const seats = startSeats(room, ["عمر", "كريم", "نور"]);
    expect(seats).toHaveLength(4);
    expect(seats.filter((s) => s.bot)).toHaveLength(2);
    setBotCount(room, 0); // «لأ، من غير بوتس» اختيار صريح
    expect(startSeats(room, ["عمر"])).toHaveLength(2);
    expect(startSeats(room, ["عمر"], 1).filter((s) => s.bot)).toHaveLength(1);
  });
  it("disconnected guest rejoins the same seat by key or by name", () => {
    const room = createRoom("ABC123", admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    setConnected(room, "g1", false);
    const back = joinRoom(room, { key: "new-key", name: "عمر" });
    expect(back).toEqual({ ok: true, rejoined: true });
    expect(room.members).toHaveLength(2);
    expect(room.members[1].connected).toBe(true);
  });
  it("new guests cannot join after the game started", () => {
    const room = createRoom("ABC123", admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    room.phase = "playing";
    expect(joinRoom(room, { key: "late", name: "متأخر" }).ok).toBe(false);
    // بس اللي كان موجود ورجع يدخل عادي
    setConnected(room, "g1", false);
    expect(joinRoom(room, { key: "g1", name: "عمر" }).ok).toBe(true);
  });
  it("play again returns everyone to the same room waiting screen", () => {
    const room = createRoom("ABC123", admin);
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
    const room = createRoom("ABC123", admin);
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
  it("negative player cannot roll or end turn, can sell/deal/surrender", () => {
    const { room, game } = setup();
    game.players[0].cash = -50; // الأدمن دوره وسالب
    game.props[9].owner = 0;
    expect(authorizeAction(room, game, admin.key, { kind: "roll" })).toBe(false);
    game.phase = "end";
    expect(authorizeAction(room, game, admin.key, { kind: "endTurn" })).toBe(false);
    expect(authorizeAction(room, game, admin.key, { kind: "sellProperty", tile: 9 })).toBe(true);
    expect(authorizeAction(room, game, admin.key, { kind: "surrender" })).toBe(true);
    expect(authorizeAction(room, game, "g1", { kind: "surrender" })).toBe(false); // موجب
    // حد يسلفه بديل عادي وهو سالب، أو يشتري بلده
    const loan = { to: 0, giveCash: 100, getCash: 0, giveProps: [], getProps: [] };
    expect(authorizeAction(room, game, "g1", { kind: "tradeOffer", offer: loan })).toBe(true);
    const sellLand = { to: 1, giveCash: 0, getCash: 150, giveProps: [9], getProps: [] };
    expect(authorizeAction(room, game, admin.key, { kind: "tradeOffer", offer: sellLand })).toBe(true);
    // رجع موجب: يقدر ينهي دوره
    game.players[0].cash = 10;
    expect(authorizeAction(room, game, admin.key, { kind: "endTurn" })).toBe(true);
    expect(authorizeAction(room, game, admin.key, { kind: "surrender" })).toBe(false);
  });
  it("only the admin chooses bots and starts, in the waiting room", () => {
    const room = createRoom("ABC123", admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    expect(authorizeAction(room, null, "g1", { kind: "setBots", botCount: 1 })).toBe(false);
    expect(authorizeAction(room, null, admin.key, { kind: "setBots", botCount: 1 })).toBe(true);
    expect(authorizeAction(room, null, "g1", { kind: "start", botCount: 0 })).toBe(false);
    expect(authorizeAction(room, null, admin.key, { kind: "start", botCount: 0 })).toBe(true);
    room.phase = "playing";
    expect(authorizeAction(room, null, admin.key, { kind: "setBots", botCount: 1 })).toBe(false);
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
    game.players[0].cash = -10;
    expect(authorizeAction(room, game, admin.key, { kind: "sellProperty", tile: 27 })).toBe(true);
    game.turn = 1; game.phase = "end";
    // وهو سالب يقدر يبيع حتى لو مش دوره عشان يرجع موجب
    expect(authorizeAction(room, game, admin.key, { kind: "sellProperty", tile: 27 })).toBe(true);
    game.players[0].cash = 100;
    expect(authorizeAction(room, game, admin.key, { kind: "sellProperty", tile: 27 })).toBe(false);
  });
});

describe("free-text chat", () => {
  it("any room member can write anything, in waiting and in game", () => {
    const room = createRoom("ABC123", admin);
    joinRoom(room, { key: "g1", name: "عمر" });
    expect(authorizeAction(room, null, "g1", { kind: "chat", text: "ازيك يا صاحبي" })).toBe(true);
    expect(authorizeAction(room, null, admin.key, { kind: "chat", text: "تمام" })).toBe(true);
  });
  it("bots and strangers cannot chat, empty text is rejected", () => {
    const room = createRoom("ABC123", admin);
    expect(authorizeAction(room, null, "bot-0", { kind: "chat", text: "هاي" })).toBe(false);
    expect(authorizeAction(room, null, "stranger", { kind: "chat", text: "هاي" })).toBe(false);
    expect(authorizeAction(room, null, admin.key, { kind: "chat", text: "   " })).toBe(false);
    setConnected(room, admin.key, false);
    expect(authorizeAction(room, null, admin.key, { kind: "chat", text: "هاي" })).toBe(false);
  });
  it("text is cleaned: no HTML, no control chars, capped length", () => {
    expect(cleanChatText("  <b>سلام</b>\n<script>x</script>  ")).toBe("سلام x");
    expect(cleanChatText("أ".repeat(500))).toHaveLength(CHAT_MAX_LEN);
    expect(cleanChatText(42)).toBe("");
    expect(cleanChatText("<img src=x onerror=alert(1)>")).toBe("");
  });
  it("messages carry sender name/color/time and history is capped", () => {
    let chat: ChatMessage[] = [];
    for (let i = 0; i < CHAT_KEEP + 5; i++) {
      chat = appendChatMessage(chat,
        { key: "g1", name: "عمر", color: "#FFB52E" }, `رسالة ${i}`, 1000 + i)!;
    }
    expect(chat).toHaveLength(CHAT_KEEP);
    expect(chat[chat.length - 1]).toMatchObject(
      { key: "g1", name: "عمر", color: "#FFB52E", text: `رسالة ${CHAT_KEEP + 4}` });
    expect(appendChatMessage(chat, { key: "g1", name: "عمر", color: "#fff" }, "  ")).toBeNull();
  });
  it("reviveChat converts legacy strings and drops garbage", () => {
    expect(reviveChat(["عمر: يلا بينا", 7, null, { text: "تمام", name: "يوسف" }])
      .map((m) => [m.name, m.text])).toEqual([["عمر", "يلا بينا"], ["يوسف", "تمام"]]);
    expect(reviveChat("nope")).toEqual([]);
  });
});
