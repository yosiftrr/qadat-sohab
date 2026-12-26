import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isCurrentPeer, notifyGuestsHostPresence, notifyHostPresence,
  parseJoin, parseRelay, planJoin, relayGuest, relayHost,
} from "./relay.js";

const fakeSocket = () => {
  const sent = [];
  return { sent, closed: false, send: (s) => sent.push(JSON.parse(s)), close() { this.closed = true; } };
};
const peer = (role, key, seq = 1) => ({ socket: fakeSocket(), role, key, seq });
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

describe("planJoin وتمرير الرسايل", () => {
  it("هوست ينشئ وضيف ينضم والرسايل تعدي في الاتجاهين", () => {
    const host = peer("host", "hk"), guest = peer("guest", "gk", 2);
    assert.equal(planJoin([], { role: "host", key: "hk" }, host.socket).hostPresent, true);
    const plan = planJoin([host], { role: "guest", key: "gk" }, guest.socket);
    assert.equal(plan.hostPresent, true);
    assert.deepEqual(plan.replaced, []);

    const peers = [host, guest];
    assert.equal(relayGuest(peers, "gk", { type: "hello", key: "gk", name: "أمير" }), true);
    assert.deepEqual(host.socket.sent.at(-1),
      { t: "guest", from: "gk", msg: { type: "hello", key: "gk", name: "أمير" } });

    assert.equal(relayHost(peers, undefined, { type: "snapshot", n: 1 }), 1);
    assert.deepEqual(guest.socket.sent.at(-1), { t: "host", msg: { type: "snapshot", n: 1 } });
  });

  it("reject موجه لضيف بعينه ميوصلش لغيره", () => {
    const host = peer("host", "hk");
    const g1 = peer("guest", "g1", 2), g2 = peer("guest", "g2", 3);
    const peers = [host, g1, g2];
    assert.equal(relayHost(peers, "g1", { type: "reject", reason: "كاملة" }), 1);
    assert.equal(g1.socket.sent.length, 1);
    assert.equal(g2.socket.sent.length, 0);
    assert.equal(relayHost(peers, "مفيش", { type: "reject" }), 0);
  });

  it("ضيف يدخل أوضة لسه مفيهاش هوست: hostPresent false ورسالته متضيعش في الفراغ", () => {
    const guest = peer("guest", "gk");
    assert.equal(planJoin([], { role: "guest", key: "gk" }, guest.socket).hostPresent, false);
    assert.equal(relayGuest([guest], "gk", { type: "hello" }), false);
  });

  it("سقف الضيوف: ضيف جديد زيادة يترفض، والراجع مكانه ميترفضش", () => {
    const peers = [peer("host", "hk")];
    for (let i = 0; i < 8; i++) peers.push(peer("guest", `g${i}`, i + 2));
    assert.equal(planJoin(peers, { role: "guest", key: "g9" }, fakeSocket()).error, "الأوضة مليانة");
    const back = planJoin(peers, { role: "guest", key: "g0" }, fakeSocket());
    assert.ok(!back.error);
    assert.equal(back.replaced.length, 1);
  });
});

describe("انقطاع ورجوع", () => {
  it("ضيف رجع بوصلة جديدة: القديمة تتبدل وقفلها مش انقطاع", () => {
    const host = peer("host", "hk", 1);
    const oldGuest = peer("guest", "gk", 2);
    const newGuest = peer("guest", "gk", 3);
    const plan = planJoin([host, oldGuest], { role: "guest", key: "gk" }, newGuest.socket);
    assert.deepEqual(plan.replaced, [oldGuest]);
    const peers = [host, oldGuest, newGuest];
    assert.equal(isCurrentPeer(peers, oldGuest), false);
    assert.equal(isCurrentPeer(peers, newGuest), true);
    // انقطاع الحالية يبلغ الهوست
    notifyHostPresence([host], "gk", false);
    assert.deepEqual(host.socket.sent.at(-1), { t: "presence", key: "gk", connected: false });
  });

  it("هوست رجع بوصلة جديدة: القديم يتبدل والضيوف يتبلغوا إنه رجع", () => {
    const oldHost = peer("host", "hk", 1);
    const guest = peer("guest", "gk", 2);
    const newHost = peer("host", "hk", 3);
    const plan = planJoin([oldHost, guest], { role: "host", key: "hk" }, newHost.socket);
    assert.deepEqual(plan.replaced, [oldHost]);
    assert.equal(isCurrentPeer([oldHost, guest, newHost], oldHost), false);
    notifyGuestsHostPresence([newHost, guest], true);
    assert.deepEqual(guest.socket.sent.at(-1), { t: "host-presence", connected: true });
    notifyGuestsHostPresence([guest], false);
    assert.deepEqual(guest.socket.sent.at(-1), { t: "host-presence", connected: false });
  });
});
