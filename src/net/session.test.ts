import { describe, it, expect } from "vitest";
import {
  makeSession, parseSession, decideRestore, reviveHostSave,
  joinTimedOut, JOIN_TIMEOUT_MS, type HostSave,
} from "./session";
import { createRoom, joinRoom } from "./room";
import { createGame } from "../game/engine";

const now = 1_700_000_000_000;

function hostSave(): HostSave {
  const room = createRoom("ABC123", { key: "admin-key", name: "يوسف" });
  joinRoom(room, { key: "g1", name: "عمر" });
  room.phase = "playing";
  const game = createGame(
    [{ name: "يوسف", bot: false, key: "admin-key" }, { name: "عمر", bot: false, key: "g1" }],
    Math.random, false,
  );
  game.players[1].cash = 777;
  return {
    room, game,
    timer: { endsAt: now - 5000, grant: "time", grantEndsAt: now - 1000 },
    offer: null, chat: [{ id: 1, key: "g1", name: "عمر", color: "#FFB52E", text: "يلا بينا", at: now }], diceSeq: 4, focusTile: 9,
    pendingDouble: false, grantUsed: true,
  };
}

describe("session save/parse", () => {
  it("guest session round-trips through JSON", () => {
    const s = makeSession("guest", "abc123", "عمر", "g1", undefined, now);
    expect(parseSession(JSON.stringify(s), now)).toEqual(s);
    expect(s.code).toBe("ABC123");
  });
  it("host session keeps the whole game state", () => {
    const s = makeSession("host", "ABC123", "يوسف", "admin-key", hostSave(), now);
    const back = parseSession(JSON.stringify(s), now);
    expect(back?.host?.game?.players[1].cash).toBe(777);
    expect(back?.host?.room.code).toBe("ABC123");
  });
  it("rejects garbage, old sessions, and host saves without a room", () => {
    expect(parseSession("not json", now)).toBeNull();
    expect(parseSession(null, now)).toBeNull();
    const old = makeSession("guest", "ABC123", "عمر", "g1", undefined, now - 25 * 60 * 60 * 1000);
    expect(parseSession(JSON.stringify(old), now)).toBeNull();
    const noRoom = makeSession("host", "ABC123", "يوسف", "admin-key", undefined, now);
    expect(parseSession(JSON.stringify(noRoom), now)).toBeNull();
  });
});

describe("restore decision on load/refresh", () => {
  const guest = makeSession("guest", "ABC123", "عمر", "g1", undefined, now);
  const host = makeSession("host", "ABC123", "يوسف", "admin-key", hostSave(), now);
  it("guest refresh returns to the same room without typing", () => {
    expect(decideRestore(guest, "", "عمر"))
      .toEqual({ kind: "guest", code: "ABC123", name: "عمر", restored: true });
    // حتى لو اللينك فيه نفس الكود
    expect(decideRestore(guest, "ABC123", "عمر").kind).toBe("guest");
  });
  it("host refresh reopens the same room as host, even with ?room= in the URL", () => {
    expect(decideRestore(host, "ABC123", "يوسف").kind).toBe("host");
    expect(decideRestore(host, "", "يوسف").kind).toBe("host");
  });
  it("invite link to a different room wins over the old session", () => {
    expect(decideRestore(host, "XYZ789", "يوسف"))
      .toEqual({ kind: "guest", code: "XYZ789", name: "يوسف", restored: false });
  });
  it("no session and no name means show the form", () => {
    expect(decideRestore(null, "XYZ789", "")).toEqual({ kind: "none" });
    expect(decideRestore(null, "", "")).toEqual({ kind: "none" });
  });
});

describe("host revive after refresh", () => {
  it("guests show disconnected until they reconnect, game state intact, timer reset", () => {
    const revived = reviveHostSave(hostSave(), "admin-key", now);
    expect(revived.room.members.map((m) => m.connected)).toEqual([true, false]);
    expect(revived.game?.players[1].disconnected).toBe(true);
    expect(revived.game?.players[0].disconnected).toBe(false);
    expect(revived.game?.players[1].cash).toBe(777);
    expect(revived.timer.endsAt).toBe(now + 60000);
    expect(revived.timer.grant).toBeNull();
  });
});

describe("join retry timing", () => {
  it("times out only after the join deadline", () => {
    expect(joinTimedOut(now, now + JOIN_TIMEOUT_MS - 1)).toBe(false);
    expect(joinTimedOut(now, now + JOIN_TIMEOUT_MS)).toBe(true);
  });
});

describe("chat survives refresh", () => {
  it("host save keeps chat messages after revive", () => {
    const revived = reviveHostSave(hostSave(), "admin-key", now);
    expect(revived.chat).toHaveLength(1);
    expect(revived.chat[0]).toMatchObject({ name: "عمر", text: "يلا بينا" });
  });
  it("old canned-phrase chat strings are converted, not lost", () => {
    const save = hostSave();
    (save as { chat: unknown }).chat = ["عمر: هفلّسك", "يوسف: استنى عليا"];
    const revived = reviveHostSave(save, "admin-key", now);
    expect(revived.chat.map((m) => [m.name, m.text]))
      .toEqual([["عمر", "هفلّسك"], ["يوسف", "استنى عليا"]]);
  });
});
