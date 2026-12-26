import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Rooms, ROOM_GRACE_MS, parseJoin, parseRelay,
  relayGuest, relayHost, notifyHostPresence, notifyGuestsHostPresence,
} from "./relay.js";

const fakeSocket = () => {
  const sent = [];
  return { sent, closed: false, send: (s) => sent.push(JSON.parse(s)), close() { this.closed = true; } };
};
const joinMsg = (role, code = "ABC123", key = "k1", name = "أمير") =>
  JSON.stringify({ t: "join", role, code, key, name });

describe("parseJoin", () => {
  it("يقبل هوست وضيف وينضف الكود", () => {
    assert.deepEqual(parseJoin(joinMsg("host", " abc-123 ")),
      { role: "host", code: "ABC123", key: "k1", name: "أمير" });
    assert.equal(parseJoin(joinMsg("guest")).role, "guest");
  });
  it("يرفض البايظ", () => {
    assert.equal(parseJoin("مش json"), null);
    assert.equal(parseJoin(JSON.stringify({ t: "guest", msg: {} })), null);
    assert.equal(parseJoin(joinMsg("admin")), null);
    assert.equal(parseJoin(joinMsg("guest", "AB")), null);
    assert.equal(parseJoin(JSON.stringify({ t: "join", role: "guest", code: "ABC123" })), null);
  });
});

describe("parseRelay", () => {
  it("الضيف يبعت hello/action/ping بس", () => {
    for (const type of ["hello", "action", "ping"]) {
      assert.equal(parseRelay(JSON.stringify({ t: "guest", msg: { type } }), "guest").kind, "guest");
    }
    assert.equal(parseRelay(JSON.stringify({ t: "guest", msg: { type: "snapshot" } }), "guest"), null);
    assert.equal(parseRelay(JSON.stringify({ t: "host", msg: { type: "snapshot" } }), "guest"), null);
  });
  it("الهوست يبعت snapshot/reject بس، وto اختياري", () => {
    assert.deepEqual(
      parseRelay(JSON.stringify({ t: "host", to: "k9", msg: { type: "reject", reason: "كاملة" } }), "host"),
      { kind: "host", to: "k9", msg: { type: "reject", reason: "كاملة" } });
    assert.equal(parseRelay(JSON.stringify({ t: "host", msg: { type: "hello" } }), "host"), null);
    assert.equal(parseRelay("مش json", "host"), null);
  });
});

describe("Rooms: إنشاء وانضمام وتمرير", () => {
  it("هوست ينشئ وضيف ينضم والرسايل تعدي في الاتجاهين", () => {
    const rooms = new Rooms();
    const host = fakeSocket(), guest = fakeSocket();
    const h = rooms.join({ role: "host", code: "ABC123", key: "hk" }, host);
    assert.equal(h.hostPresent, true);
    const g = rooms.join({ role: "guest", code: "ABC123", key: "gk" }, guest);
    assert.equal(g.hostPresent, true);

    assert.equal(relayGuest(g.room, "gk", { type: "hello", key: "gk", name: "أمير" }), true);
    assert.deepEqual(host.sent.at(-1),
      { t: "guest", from: "gk", msg: { type: "hello", key: "gk", name: "أمير" } });

    assert.equal(relayHost(g.room, undefined, { type: "snapshot", n: 1 }), 1);
    assert.deepEqual(guest.sent.at(-1), { t: "host", msg: { type: "snapshot", n: 1 } });
  });

  it("reject موجه لضيف بعينه ميوصلش لغيره", () => {
    const rooms = new Rooms();
    rooms.join({ role: "host", code: "ABC123", key: "hk" }, fakeSocket());
    const g1 = fakeSocket(), g2 = fakeSocket();
    const { room } = rooms.join({ role: "guest", code: "ABC123", key: "g1" }, g1);
    rooms.join({ role: "guest", code: "ABC123", key: "g2" }, g2);
    assert.equal(relayHost(room, "g1", { type: "reject", reason: "كاملة" }), 1);
    assert.equal(g1.sent.length, 1);
    assert.equal(g2.sent.length, 0);
    assert.equal(relayHost(room, "مفيش", { type: "reject" }), 0);
  });

  it("ضيف يدخل أوضة لسه مفيهاش هوست: hostPresent false ورسالته متضيعش في الفراغ", () => {
    const rooms = new Rooms();
    const g = rooms.join({ role: "guest", code: "XYZ789", key: "gk" }, fakeSocket());
    assert.equal(g.hostPresent, false);
    assert.equal(relayGuest(g.room, "gk", { type: "hello" }), false);
  });

  it("أوض منفصلة بالكود", () => {
    const rooms = new Rooms();
    const h1 = fakeSocket(), h2 = fakeSocket();
    rooms.join({ role: "host", code: "AAAA11", key: "h1" }, h1);
    const { room } = rooms.join({ role: "host", code: "BBBB22", key: "h2" }, h2);
    rooms.join({ role: "guest", code: "BBBB22", key: "g" }, fakeSocket());
    relayGuest(room, "g", { type: "ping", key: "g" });
    assert.equal(h1.sent.length, 0);
    assert.equal(h2.sent.length, 1);
  });
});

describe("Rooms: انقطاع ورجوع وتنضيف", () => {
  it("ضيف يطلع والهوست يتبلغ، وقفل وصلة قديمة بعد الرجوع ميبلغش", () => {
    const rooms = new Rooms();
    const host = fakeSocket();
    rooms.join({ role: "host", code: "ABC123", key: "hk" }, host);
    const oldGuest = fakeSocket(), newGuest = fakeSocket();
    rooms.join({ role: "guest", code: "ABC123", key: "gk" }, oldGuest);
    // رجع بوصلة جديدة (ريفريش): القديمة تتبدل
    const re = rooms.join({ role: "guest", code: "ABC123", key: "gk" }, newGuest);
    assert.equal(re.replaced, oldGuest);
    // قفل القديمة بعد كده مش انقطاع
    assert.equal(rooms.leave("ABC123", "guest", "gk", oldGuest), null);
    // قفل الحالية انقطاع حقيقي
    const gone = rooms.leave("ABC123", "guest", "gk", newGuest);
    assert.equal(gone.kind, "guest-gone");
    notifyHostPresence(gone.room, "gk", false);
    assert.deepEqual(host.sent.at(-1), { t: "presence", key: "gk", connected: false });
  });

  it("هوست يعمل ريفريش: الأوضة تعيش والضيوف يتبلغوا ويرجع مكانه", () => {
    const rooms = new Rooms();
    const host = fakeSocket(), guest = fakeSocket();
    rooms.join({ role: "host", code: "ABC123", key: "hk" }, host);
    rooms.join({ role: "guest", code: "ABC123", key: "gk" }, guest);
    const gone = rooms.leave("ABC123", "host", "hk", host);
    assert.equal(gone.kind, "host-gone");
    notifyGuestsHostPresence(gone.room, false);
    assert.deepEqual(guest.sent.at(-1), { t: "host-presence", connected: false });
    // الأوضة لسه موجودة عشان فيها ضيف
    assert.equal(rooms.sweep(Date.now() + ROOM_GRACE_MS + 99999), 0);
    const back = rooms.join({ role: "host", code: "ABC123", key: "hk" }, fakeSocket());
    assert.equal(back.hostPresent, true);
    assert.equal(back.room.guests.size, 1);
  });

  it("أوضة فاضية تمامًا تتمسح بعد المهلة بس", () => {
    const rooms = new Rooms();
    const host = fakeSocket();
    const t0 = 1_000_000;
    rooms.join({ role: "host", code: "ABC123", key: "hk" }, host, t0);
    rooms.leave("ABC123", "host", "hk", host, t0);
    assert.equal(rooms.sweep(t0 + ROOM_GRACE_MS - 1), 0);
    assert.equal(rooms.sweep(t0 + ROOM_GRACE_MS + 1), 1);
    assert.equal(rooms.size, 0);
  });

  it("سقف الضيوف: ضيف جديد زيادة يترفض، والراجع مكانه ميترفضش", () => {
    const rooms = new Rooms();
    rooms.join({ role: "host", code: "ABC123", key: "hk" }, fakeSocket());
    for (let i = 0; i < 8; i++) {
      assert.ok(!rooms.join({ role: "guest", code: "ABC123", key: `g${i}` }, fakeSocket()).error);
    }
    assert.equal(rooms.join({ role: "guest", code: "ABC123", key: "g9" }, fakeSocket()).error, "الأوضة مليانة");
    assert.ok(!rooms.join({ role: "guest", code: "ABC123", key: "g0" }, fakeSocket()).error);
  });
});
