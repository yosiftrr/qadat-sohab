import mqtt, { type MqttClient } from "mqtt";
import { normalizeCode, type ClientMessage, type HostMessage } from "./room";

// النقل: MQTT over WebSocket عبر بروكر عام، بدل WebRTC المباشر اللي كان
// بيقع على شبكات موبايل كتير. الهوست هو المرجع وبيشغّل المحرك، الضيوف
// يبعتوا hello/actions/ping والهوست يبعت snapshot للكل. كود الأوضة هو
// سر الدخول، ومفيش بيانات حساسة في الرسايل (حالة لعبة صحاب بس).

// أكتر من بروكر عام، وبنتصل بيهم كلهم بالتوازي في نفس الوقت مش
// بالتدوير: التدوير كان بيخلي الهوست على بروكر والضيف على بروكر تاني
// فميتقابلوش أبدًا. النشر على الكل والاشتراك على الكل، والتكرار بيتلغي
// بمعرّف رسالة فريد.
export const BROKERS = [
  "wss://mqtt-dashboard.com:8884/mqtt",
  "wss://broker.emqx.io:8084/mqtt",
  "wss://test.mosquitto.org:8081/mqtt",
];

// Topics منفصلة لكل أوضة بكودها: اتجاه للهوست واتجاه للضيوف.
export const hostTopic = (code: string) => `qadat-sohab/v1/room/${normalizeCode(code)}/host`;
export const guestTopic = (code: string) => `qadat-sohab/v1/room/${normalizeCode(code)}/guest`;

export interface GuestWire {
  from: string;
  msg: ClientMessage | { type: "ping"; key: string };
}
export interface HostWire { to?: string; msg: HostMessage }

export function encodeWire(wire: GuestWire | HostWire): string {
  return JSON.stringify(wire);
}
export function decodeGuestWire(raw: string): GuestWire | null {
  try {
    const w = JSON.parse(raw) as Partial<GuestWire>;
    if (typeof w.from !== "string" || !w.from || !w.msg || typeof w.msg !== "object") return null;
    const t = (w.msg as { type?: unknown }).type;
    if (t !== "hello" && t !== "action" && t !== "ping") return null;
    return w as GuestWire;
  } catch { return null; }
}
export function decodeHostWire(raw: string): HostWire | null {
  try {
    const w = JSON.parse(raw) as Partial<HostWire>;
    if (!w.msg || typeof w.msg !== "object") return null;
    const t = (w.msg as { type?: unknown }).type;
    if (t !== "snapshot" && t !== "reject") return null;
    return w as HostWire;
  } catch { return null; }
}

// --- الحضور: heartbeat من كل ضيف، والهوست يعلّم disconnected بس بعد
// غياب حقيقي، مش من قفل اتصال قديم ---
export const PING_MS = 3000; // الضيف يبعت ping كل 3 ثواني
export const PRESENCE_TIMEOUT_MS = 10000; // غياب أطول من كده = disconnected

export class Presence {
  private lastSeen = new Map<string, number>();
  seen(key: string, now = Date.now()) { this.lastSeen.set(key, now); }
  forget(key: string) { this.lastSeen.delete(key); }
  isPresent(key: string, now = Date.now()): boolean {
    const at = this.lastSeen.get(key);
    return at !== undefined && now - at <= PRESENCE_TIMEOUT_MS;
  }
  // مفاتيح كانت حاضرة وبقت غايبة من آخر فحص (تتنده دوريًا من الهوست)
  staleKeys(now = Date.now()): string[] {
    const stale: string[] = [];
    this.lastSeen.forEach((at, key) => {
      if (now - at > PRESENCE_TIMEOUT_MS) stale.push(key);
    });
    stale.forEach((k) => this.lastSeen.delete(k));
    return stale;
  }
}

// --- ظرف الرسالة: معرّف فريد + رقم تسلسلي من المرسل، عشان نفس الرسالة
// لو وصلت من أكتر من بروكر تتنفذ مرة واحدة، والرسالة القديمة اللي
// وصلت متأخر من بروكر بطيء متبوظش حالة أحدث وصلت من بروكر أسرع ---
export interface Envelope { id: string; from: string; seq: number; body: string }

export function encodeEnvelope(env: Envelope): string {
  return JSON.stringify({ q: 1, ...env });
}
export function decodeEnvelope(raw: string): Envelope | null {
  try {
    const e = JSON.parse(raw) as Partial<Envelope> & { q?: unknown };
    if (e.q !== 1 || typeof e.id !== "string" || typeof e.from !== "string"
      || typeof e.seq !== "number" || typeof e.body !== "string") return null;
    return { id: e.id, from: e.from, seq: e.seq, body: e.body };
  } catch { return null; }
}

export const DEDUPE_WINDOW_MS = 120000;

// إلغاء تكرار: نفس الـ id مرة واحدة بس، ورسالة أقدم من آخر رقم شفناه
// من نفس المرسل بتترمي (وصلت متأخر من بروكر تاني).
export class Dedupe {
  private seenIds = new Map<string, number>();
  private lastSeq = new Map<string, number>();
  accept(env: Envelope, now = Date.now()): boolean {
    // تنضيف النافذة
    if (this.seenIds.size > 500) {
      this.seenIds.forEach((at, id) => {
        if (now - at > DEDUPE_WINDOW_MS) this.seenIds.delete(id);
      });
    }
    if (this.seenIds.has(env.id)) return false;
    const last = this.lastSeq.get(env.from) ?? -1;
    if (env.seq <= last) return false;
    this.seenIds.set(env.id, now);
    this.lastSeq.set(env.from, env.seq);
    return true;
  }
}

// النشر على كل عميل متصل فعلًا؛ بيرجع عدد اللي اتنشر عليهم.
export interface Publishable {
  connected: boolean;
  publish: (topic: string, payload: string, opts: { qos: 1 }) => void;
}
export function publishToAll(clients: Publishable[], topic: string, payload: string): number {
  let sent = 0;
  for (const c of clients) {
    if (!c.connected) continue;
    try { c.publish(topic, payload, { qos: 1 }); sent++; } catch { /* بروكر وقع، الباقي يكمل */ }
  }
  return sent;
}

export interface MqttLinkOpts {
  clientId: string;
  topic: string; // اللي بنسمع عليه
  onMessage: (payload: string) => void;
  onConnect: () => void; // كل مرة بروكر يوصل ويشترك (أول مرة وبعد أي رجوع)
  onDown?: () => void; // كل البروكرز وقعوا
}

interface BrokerConn {
  url: string;
  client: MqttClient | null;
  connected: boolean;
  retries: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const logNet = (...args: unknown[]) => {
  try { console.debug("[qadat-net]", ...args); } catch { /* ignore */ }
};

// وصلة MQTT على كل البروكرز بالتوازي: اشتراك على الكل، نشر على الكل،
// إلغاء تكرار بالمعرّف. لو بروكر وقع الباقيين يكملوا، واللي يرجع يعيد
// الاشتراك لوحده وينادي onConnect عشان الطرف التاني يعيد المزامنة.
export class MqttLink {
  private conns: BrokerConn[] = [];
  private closed = false;
  private seq = 0;
  private dedupe = new Dedupe();
  private outbox: { topic: string; payload: string }[] = [];
  connected = false;

  constructor(private opts: MqttLinkOpts) {
    this.conns = BROKERS.map((url) => ({
      url, client: null, connected: false, retries: 0, timer: null,
    }));
    this.conns.forEach((conn, i) => this.connectBroker(conn, i));
  }

  private connectBroker(conn: BrokerConn, idx: number) {
    if (this.closed) return;
    // clientId مختلف لكل بروكر ولكل محاولة عشان مفيش جلسة قديمة تطرد الجديدة
    const client = mqtt.connect(conn.url, {
      clientId: `${this.opts.clientId}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      clean: true,
      reconnectPeriod: 0, // إحنا اللي بندير إعادة الاتصال لكل بروكر لوحده
      connectTimeout: 8000,
      keepalive: 30,
    });
    conn.client = client;
    // مهلة للاتصال والاشتراك مع بعض: بروكر فتح بس الاشتراك علّق = واقع
    const failTimer = setTimeout(() => {
      if (!conn.connected) {
        logNet("broker timeout", conn.url);
        try { client.end(true); } catch { /* ignore */ }
        this.scheduleRetry(conn, idx);
      }
    }, 9000);
    client.on("connect", () => {
      if (this.closed || conn.client !== client) return;
      conn.retries = 0;
      const subscribe = () => {
        client.subscribe(this.opts.topic, { qos: 1 }, (err) => {
          if (this.closed || conn.client !== client) return;
          if (err) {
            logNet("subscribe failed", conn.url, String(err));
            conn.timer = setTimeout(subscribe, 2000);
            return;
          }
          clearTimeout(failTimer);
          conn.connected = true;
          this.connected = true;
          logNet("broker connected+subscribed", conn.url,
            `${this.conns.filter((c) => c.connected).length}/${this.conns.length}`);
          this.flushOutbox();
          this.opts.onConnect();
        });
      };
      subscribe();
    });
    client.on("message", (topic, payload) => {
      if (topic !== this.opts.topic || this.closed) return;
      const raw = payload.toString();
      const env = decodeEnvelope(raw);
      if (!env) { this.opts.onMessage(raw); return; } // رسالة من نسخة قديمة
      if (env.from === this.opts.clientId) return; // صدى رسايلنا إحنا
      if (!this.dedupe.accept(env)) return;
      this.opts.onMessage(env.body);
    });
    const down = () => {
      if (this.closed || conn.client !== client) return;
      clearTimeout(failTimer);
      if (conn.timer) { clearTimeout(conn.timer); conn.timer = null; }
      const wasConnected = conn.connected;
      conn.connected = false;
      conn.client = null;
      try { client.end(true); } catch { /* ignore */ }
      const anyLeft = this.conns.some((c) => c.connected);
      this.connected = anyLeft;
      logNet("broker down", conn.url, anyLeft ? "others still up" : "ALL DOWN");
      if (wasConnected && !anyLeft) this.opts.onDown?.();
      this.scheduleRetry(conn, idx);
    };
    client.on("close", down);
    client.on("error", (err) => logNet("broker error", conn.url, String(err)));
  }

  private scheduleRetry(conn: BrokerConn, idx: number) {
    if (this.closed || conn.timer) return;
    conn.retries++;
    const delay = Math.min(1000 * conn.retries, 8000);
    conn.timer = setTimeout(() => {
      conn.timer = null;
      this.connectBroker(conn, idx);
    }, delay);
  }

  private flushOutbox() {
    if (!this.outbox.length) return;
    const queued = this.outbox;
    this.outbox = [];
    for (const m of queued) {
      const clients = this.conns
        .filter((c) => c.connected && c.client)
        .map((c) => c.client as unknown as Publishable);
      if (!publishToAll(clients, m.topic, m.payload)) this.outbox.push(m);
    }
  }

  publish(topic: string, payload: string) {
    if (this.closed) return;
    this.seq++;
    const envelope = encodeEnvelope({
      id: `${this.opts.clientId}:${this.seq}:${Math.random().toString(36).slice(2, 8)}`,
      from: this.opts.clientId,
      seq: this.seq,
      body: payload,
    });
    const clients = this.conns
      .filter((c) => c.connected && c.client)
      .map((c) => c.client as unknown as Publishable);
    // مفيش ولا بروكر متصل دلوقتي: الرسالة تستنى في صندوق لحد أول اتصال
    // (hello بيتعاد أصلًا، بس الأكشنز مينفعش تضيع)
    if (!publishToAll(clients, topic, envelope)) {
      this.outbox.push({ topic, payload: envelope });
      if (this.outbox.length > 100) this.outbox.splice(0, this.outbox.length - 100);
    }
  }

  close() {
    this.closed = true;
    this.connected = false;
    for (const conn of this.conns) {
      if (conn.timer) clearTimeout(conn.timer);
      try { conn.client?.end(true); } catch { /* ignore */ }
      conn.client = null;
      conn.connected = false;
    }
    this.outbox = [];
  }
}

export const makeClientId = (role: string, key: string) =>
  `qadat-${role}-${key}-${Math.random().toString(36).slice(2, 8)}`;
