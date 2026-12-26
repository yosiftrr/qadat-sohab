import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker, { Room } from "./worker.js";

// محاكاة Durable Object state + WebSocketPair زي ما Cloudflare بيعملهم،
// بما فيهم الـ attachments اللي بتعيش مع الـ Hibernation.
class FakeSocket {
  constructor() { this.sent = []; this.closed = null; this.att = null; }
  send(s) { this.sent.push(JSON.parse(s)); }
  close(code, reason) { this.closed = { code, reason }; }
  serializeAttachment(att) { this.att = structuredClone(att); }
  deserializeAttachment() { return this.att ? structuredClone(this.att) : null; }
}

function fakeState() {
  const sockets = new Set();
  const store = new Map();
  let alarm = null;
  return {
    sockets,
    store,
    get alarmAt() { return alarm; },
    // زي Cloudflare الحقيقي: الكولباكس بتتنفذ بالترتيب ومفيش حدث يعدي قبلها
    blockConcurrencyWhile: (() => {
      let chain = Promise.resolve();
      return (fn) => { chain = chain.then(fn, fn); return chain; };
    })(),
    acceptWebSocket: (ws) => sockets.add(ws),
    getWebSockets: () => [...sockets].filter((ws) => !ws.closed),
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => { store.set(k, v); },
      deleteAll: async () => { store.clear(); alarm = null; },
      getAlarm: async () => alarm,
      setAlarm: async (at) => { alarm = at; },
    },
  };
}

globalThis.WebSocketPair = class {
  constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); }
};
globalThis.Response = class {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    this.webSocket = init.webSocket;
  }
  async text() { return this.body ?? ""; }
};

const wsRequest = (code) => ({
  url: `https://qadat-sohab.example.workers.dev/?room=${code}`,
  method: "GET",
  headers: { get: (h) => (h === "Upgrade" ? "websocket" : null) },
});
const join = (role, code, key, name = "أمير") =>
  JSON.stringify({ t: "join", role, code, key, name });

// وصلة جديدة للأوضة: بيرجع socket السيرفر اللي الـ DO ماسكه
async function connect(room, code) {
  const before = new Set(room.state.sockets);
  const res = await room.fetch(wsRequest(code));
  assert.equal(res.status, 101);
  return [...room.state.sockets].find((ws) => !before.has(ws));
}

describe("Room Durable Object", () => {
  it("هوست وضيف يدخلوا والرسايل تعدي في الاتجاهين بنفس البروتوكول", async () => {
    const room = new Room(fakeState());
    const host = await connect(room, "ABC123");
    await room.webSocketMessage(host, join("host", "ABC123", "hk", "يوسف"));
    assert.deepEqual(host.sent.at(-1),
      { t: "joined", role: "host", code: "ABC123", hostPresent: true });

    const guest = await connect(room, "ABC123");
    await room.webSocketMessage(guest, join("guest", "ABC123", "gk"));
    assert.deepEqual(guest.sent.at(-1),
      { t: "joined", role: "guest", code: "ABC123", hostPresent: true });
    assert.deepEqual(host.sent.at(-1), { t: "presence", key: "gk", connected: true });

    await room.webSocketMessage(guest,
      JSON.stringify({ t: "guest", msg: { type: "hello", key: "gk", name: "أمير" } }));
    assert.deepEqual(host.sent.at(-1),
      { t: "guest", from: "gk", msg: { type: "hello", key: "gk", name: "أمير" } });

    await room.webSocketMessage(host,
      JSON.stringify({ t: "host", msg: { type: "snapshot", n: 1 } }));
    assert.deepEqual(guest.sent.at(-1), { t: "host", msg: { type: "snapshot", n: 1 } });

    // reject موجه
    await room.webSocketMessage(host,
      JSON.stringify({ t: "host", to: "gk", msg: { type: "reject", reason: "كاملة" } }));
    assert.deepEqual(guest.sent.at(-1), { t: "host", msg: { type: "reject", reason: "كاملة" } });
  });

  it("join بكود غلط أو رسالة بايظة يترفض ويتقفل", async () => {
    const room = new Room(fakeState());
    const a = await connect(room, "ABC123");
    await room.webSocketMessage(a, join("guest", "XYZ789", "gk"));
    assert.equal(a.sent.at(-1).t, "error");
    assert.equal(a.closed.code, 4002);

    const b = await connect(room, "ABC123");
    await room.webSocketMessage(b, "مش json");
    assert.equal(b.closed.code, 4002);
  });

  it("ريفريش الضيف: وصلة جديدة تبدل القديمة وقفل القديمة مش انقطاع", async () => {
    const room = new Room(fakeState());
    const host = await connect(room, "ABC123");
    await room.webSocketMessage(host, join("host", "ABC123", "hk", "يوسف"));
    const oldGuest = await connect(room, "ABC123");
    await room.webSocketMessage(oldGuest, join("guest", "ABC123", "gk"));

    const newGuest = await connect(room, "ABC123");
    await room.webSocketMessage(newGuest, join("guest", "ABC123", "gk"));
    assert.equal(oldGuest.closed.code, 4004);
    const hostMsgs = host.sent.length;
    await room.webSocketClose(oldGuest);
    assert.equal(host.sent.length, hostMsgs); // محدش اتبلغ إنه طلع

    await room.webSocketClose(newGuest);
    assert.deepEqual(host.sent.at(-1), { t: "presence", key: "gk", connected: false });
  });

  it("ريفريش الهوست: الضيوف يتبلغوا إنه طلع وبعدين رجع، والأوضة تعيش", async () => {
    const room = new Room(fakeState());
    const host = await connect(room, "ABC123");
    await room.webSocketMessage(host, join("host", "ABC123", "hk", "يوسف"));
    const guest = await connect(room, "ABC123");
    await room.webSocketMessage(guest, join("guest", "ABC123", "gk"));

    host.close(1000, "refresh");
    await room.webSocketClose(host);
    assert.deepEqual(guest.sent.at(-1), { t: "host-presence", connected: false });

    const host2 = await connect(room, "ABC123");
    await room.webSocketMessage(host2, join("host", "ABC123", "hk", "يوسف"));
    assert.deepEqual(guest.sent.at(-1), { t: "host-presence", connected: true });
    // الضيف يقدر يطلب الحالة من الهوست الجديد على طول
    await room.webSocketMessage(guest,
      JSON.stringify({ t: "guest", msg: { type: "hello", key: "gk", name: "أمير" } }));
    assert.equal(host2.sent.at(-1).t, "guest");
  });

  it("أوضة فاضية تمامًا تتنضف بالألارم، واللي فيها ضيوف لأ", async () => {
    const state = fakeState();
    const room = new Room(state);
    const host = await connect(room, "ABC123");
    await room.webSocketMessage(host, join("host", "ABC123", "hk", "يوسف"));
    const guest = await connect(room, "ABC123");
    await room.webSocketMessage(guest, join("guest", "ABC123", "gk"));

    host.close(1000, "gone");
    await room.webSocketClose(host);
    await room.alarm(); // في ضيف لسه، مفيش تنضيف
    assert.equal(state.store.get("code"), "ABC123");

    guest.close(1000, "gone");
    await room.webSocketClose(guest);
    assert.ok(state.alarmAt > Date.now()); // ألارم تنضيف بعد المهلة
    await room.alarm();
    assert.equal(state.store.size, 0);
  });

  it("وصلة مبعتتش join في المهلة تتقفل بالألارم", async () => {
    const room = new Room(fakeState());
    const ws = await connect(room, "ABC123");
    ws.att.connectedAt = Date.now() - 20000;
    await room.alarm();
    assert.equal(ws.closed.code, 4001);
  });
});

describe("الـ Worker نفسه", () => {
  it("GET / يرد OK، والـ WebSocket من غير كود يترفض", async () => {
    const env = { ROOMS: { idFromName: () => ({}), get: () => ({ fetch: async () => new Response("do") }) } };
    const health = await worker.fetch(
      { url: "https://x.workers.dev/", method: "GET", headers: { get: () => null } }, env);
    assert.equal(health.status, 200);
    assert.match(await health.text(), /OK/);

    const noCode = await worker.fetch(
      { url: "https://x.workers.dev/", method: "GET", headers: { get: () => "websocket" } }, env);
    assert.equal(noCode.status, 400);
  });

  it("الـ WebSocket بكود يروح للـ Durable Object بتاع الأوضة", async () => {
    let askedCode = null;
    const env = {
      ROOMS: {
        idFromName: (code) => { askedCode = code; return {}; },
        get: () => ({ fetch: async () => new Response(null, { status: 101 }) }),
      },
    };
    const res = await worker.fetch(wsRequest("abc123"), env);
    assert.equal(askedCode, "ABC123");
    assert.equal(res.status, 101);
  });
});
