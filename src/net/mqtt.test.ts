import { describe, expect, it } from "vitest";
import {
  BROKERS, Presence, PRESENCE_TIMEOUT_MS, decodeGuestWire, decodeHostWire,
  encodeWire, guestTopic, hostTopic,
} from "./mqtt";

describe("topics الأوضة", () => {
  it("منفصلة بالكود وبالاتجاه", () => {
    expect(hostTopic("abc123")).toBe("qadat-sohab/v1/room/ABC123/host");
    expect(guestTopic("ABC123")).toBe("qadat-sohab/v1/room/ABC123/guest");
    expect(hostTopic("ABC123")).not.toBe(guestTopic("ABC123"));
    expect(hostTopic("XYZ789")).not.toContain("ABC123");
  });
  it("في أكتر من بروكر احتياطي وكلهم WSS", () => {
    expect(BROKERS.length).toBeGreaterThanOrEqual(3);
    BROKERS.forEach((b) => expect(b.startsWith("wss://")).toBe(true));
  });
});

describe("رسايل الضيوف والهوست", () => {
  it("hello وaction وping بيعدوا رايح جاي", () => {
    const hello = { from: "k1", msg: { type: "hello", key: "k1", name: "أمير" } } as const;
    expect(decodeGuestWire(encodeWire(hello))).toEqual(hello);
    const ping = { from: "k1", msg: { type: "ping", key: "k1" } } as const;
    expect(decodeGuestWire(encodeWire(ping))).toEqual(ping);
    const act = { from: "k1", msg: { type: "action", action: { kind: "roll" } } } as const;
    expect(decodeGuestWire(encodeWire(act))).toEqual(act);
  });
  it("reject موجه لضيف بعينه وsnapshot للكل", () => {
    const rej = { to: "k1", msg: { type: "reject", reason: "الأوضة كاملة" } } as const;
    expect(decodeHostWire(encodeWire(rej))).toEqual(rej);
  });
  it("رسايل بايظة أو غريبة بتترفض", () => {
    expect(decodeGuestWire("مش json")).toBeNull();
    expect(decodeGuestWire(JSON.stringify({ msg: { type: "hello" } }))).toBeNull();
    expect(decodeGuestWire(JSON.stringify({ from: "k", msg: { type: "snapshot" } }))).toBeNull();
    expect(decodeHostWire(JSON.stringify({ msg: { type: "hello" } }))).toBeNull();
    expect(decodeHostWire("")).toBeNull();
  });
});

describe("الحضور بالـ heartbeat", () => {
  it("الضيف حاضر طول ما بيبعت، وdisconnected بعد غياب حقيقي بس", () => {
    const p = new Presence();
    const t0 = 1_000_000;
    p.seen("amir", t0);
    expect(p.isPresent("amir", t0 + PRESENCE_TIMEOUT_MS - 1)).toBe(true);
    expect(p.staleKeys(t0 + PRESENCE_TIMEOUT_MS - 1)).toEqual([]);
    // ping جديد يجدد الحضور
    p.seen("amir", t0 + 9000);
    expect(p.staleKeys(t0 + 9000 + PRESENCE_TIMEOUT_MS - 1)).toEqual([]);
    // غياب أطول من المهلة = stale مرة واحدة بس
    expect(p.staleKeys(t0 + 9000 + PRESENCE_TIMEOUT_MS + 1)).toEqual(["amir"]);
    expect(p.staleKeys(t0 + 999999)).toEqual([]);
    expect(p.isPresent("amir", t0 + 999999)).toBe(false);
  });
  it("ضيف رجع بعد الغياب يبقى حاضر تاني", () => {
    const p = new Presence();
    p.seen("k", 0);
    expect(p.staleKeys(PRESENCE_TIMEOUT_MS + 1)).toEqual(["k"]);
    p.seen("k", PRESENCE_TIMEOUT_MS + 2000);
    expect(p.isPresent("k", PRESENCE_TIMEOUT_MS + 3000)).toBe(true);
  });
});

import { Dedupe, decodeEnvelope, encodeEnvelope, publishToAll } from "./mqtt";

describe("ظرف الرسالة وإلغاء التكرار بين البروكرز", () => {
  const env = (seq: number, from = "guest-1") => ({
    id: `${from}:${seq}:x`, from, seq, body: `{"n":${seq}}`,
  });
  it("الظرف بيعدي رايح جاي والبايظ بيترفض", () => {
    expect(decodeEnvelope(encodeEnvelope(env(3)))).toEqual(env(3));
    expect(decodeEnvelope("مش json")).toBeNull();
    expect(decodeEnvelope(JSON.stringify({ from: "k", msg: {} }))).toBeNull();
  });
  it("نفس الرسالة من 3 بروكرز تتنفذ مرة واحدة بس", () => {
    const d = new Dedupe();
    expect(d.accept(env(1))).toBe(true);
    expect(d.accept(env(1))).toBe(false);
    expect(d.accept(env(1))).toBe(false);
    expect(d.accept(env(2))).toBe(true);
  });
  it("رسالة قديمة وصلت متأخر من بروكر بطيء بتترمي", () => {
    const d = new Dedupe();
    expect(d.accept(env(5))).toBe(true); // snapshot جديد من بروكر سريع
    expect(d.accept(env(4))).toBe(false); // snapshot قديم من بروكر بطيء
    expect(d.accept(env(6))).toBe(true);
  });
  it("كل مرسل ليه تسلسله لوحده", () => {
    const d = new Dedupe();
    expect(d.accept(env(10, "guest-1"))).toBe(true);
    expect(d.accept(env(1, "guest-2"))).toBe(true);
    expect(d.accept(env(2, "guest-2"))).toBe(true);
    expect(d.accept(env(9, "guest-1"))).toBe(false);
  });
  it("النشر بيروح لكل المتصلين بس وبيعدي اللي وقع", () => {
    const sent: string[] = [];
    const mk = (connected: boolean, name: string) => ({
      connected,
      publish: (_t: string, p: string) => { sent.push(`${name}:${p}`); },
    });
    const broken = { connected: true, publish: () => { throw new Error("down"); } };
    const n = publishToAll([mk(true, "a"), mk(false, "b"), broken, mk(true, "c")], "t", "hello");
    expect(n).toBe(2);
    expect(sent).toEqual(["a:hello", "c:hello"]);
    expect(publishToAll([mk(false, "x")], "t", "hello")).toBe(0);
  });
});
