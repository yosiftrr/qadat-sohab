import { describe, expect, it } from "vitest";
import { SERVER_CONFIGURED, SERVER_URL } from "../config";
import {
  Presence, PRESENCE_TIMEOUT_MS, decodeGuestWire, decodeHostWire,
  encodeWire, reconnectDelayMs,
} from "./link";

describe("عنوان السيرفر", () => {
  it("الافتراضي placeholder Cloudflare لحد ما يتحط العنوان النهائي", () => {
    // في بيئة الاختبار مفيش localhost، فالافتراضي هو الـ placeholder
    // واللعبة لازم تقول إنه لسه متظبطش بدل ما تعلّق في الاتصال.
    // لما يتحط العنوان النهائي في config.ts حدّث الاختبار ده معاه.
    expect(SERVER_URL).toBe("wss://qadat-sohab.tameryoussef051.workers.dev");
    expect(SERVER_CONFIGURED).toBe(false);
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
  it("reject وsnapshot بيعدوا", () => {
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
    p.seen("amir", t0 + 9000);
    expect(p.staleKeys(t0 + 9000 + PRESENCE_TIMEOUT_MS - 1)).toEqual([]);
    expect(p.staleKeys(t0 + 9000 + PRESENCE_TIMEOUT_MS + 1)).toEqual(["amir"]);
    expect(p.staleKeys(t0 + 999999)).toEqual([]);
    expect(p.isPresent("amir", t0 + 999999)).toBe(false);
  });
  it("ضيف رجع بعد الغياب يبقى حاضر تاني، وforget بيمسحه", () => {
    const p = new Presence();
    p.seen("k", 0);
    expect(p.staleKeys(PRESENCE_TIMEOUT_MS + 1)).toEqual(["k"]);
    p.seen("k", PRESENCE_TIMEOUT_MS + 2000);
    expect(p.isPresent("k", PRESENCE_TIMEOUT_MS + 3000)).toBe(true);
    p.forget("k");
    expect(p.isPresent("k", PRESENCE_TIMEOUT_MS + 3000)).toBe(false);
  });
});

describe("إعادة الاتصال", () => {
  it("تأخير بيكبر لحد سقف 5 ثواني", () => {
    expect(reconnectDelayMs(0)).toBe(1000);
    expect(reconnectDelayMs(1)).toBe(1700);
    expect(reconnectDelayMs(100)).toBe(5000);
  });
});
