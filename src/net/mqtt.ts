import mqtt, { type MqttClient } from "mqtt";
import { normalizeCode, type ClientMessage, type HostMessage } from "./room";

// النقل: MQTT over WebSocket عبر بروكر عام، بدل WebRTC المباشر اللي كان
// بيقع على شبكات موبايل كتير. الهوست هو المرجع وبيشغّل المحرك، الضيوف
// يبعتوا hello/actions/ping والهوست يبعت snapshot للكل. كود الأوضة هو
// سر الدخول، ومفيش بيانات حساسة في الرسايل (حالة لعبة صحاب بس).

// أكتر من بروكر عام احتياطي: لو واحد وقع أو الشبكة حجبته ننقل للي بعده.
export const BROKERS = [
  "wss://broker.hivemq.com:8884/mqtt",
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

export interface MqttLinkOpts {
  clientId: string;
  topic: string; // اللي بنسمع عليه
  onMessage: (payload: string) => void;
  onConnect: () => void; // كل مرة الاتصال يرجع (أول مرة وبعد أي انقطاع)
  onDown?: () => void;
}

// وصلة MQTT بتدوير بروكرز: تحاول بالترتيب، ولو الاتصال وقع ترجع لوحدها
// وتتنقل للبروكر اللي بعده لو الحالي مبقاش بيرد.
export class MqttLink {
  private client: MqttClient | null = null;
  private brokerIdx = 0;
  private closed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  connected = false;

  constructor(private opts: MqttLinkOpts) { this.connect(); }

  private connect() {
    if (this.closed) return;
    const url = BROKERS[this.brokerIdx % BROKERS.length];
    const client = mqtt.connect(url, {
      clientId: this.opts.clientId,
      clean: true,
      reconnectPeriod: 0, // إحنا اللي بندير إعادة الاتصال والتدوير
      connectTimeout: 8000,
      keepalive: 30,
    });
    this.client = client;
    let opened = false;
    // بروكر مبيردش في 9 ثواني = جرّب اللي بعده
    this.connectTimer = setTimeout(() => {
      if (!opened && !this.closed && this.client === client) {
        this.brokerIdx++;
        try { client.end(true); } catch { /* ignore */ }
        this.connect();
      }
    }, 9000);
    client.on("connect", () => {
      if (this.closed || this.client !== client) return;
      opened = true;
      this.connected = true;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      client.subscribe(this.opts.topic, { qos: 1 }, () => {
        if (!this.closed && this.client === client) this.opts.onConnect();
      });
    });
    client.on("message", (topic, payload) => {
      if (topic === this.opts.topic && !this.closed) this.opts.onMessage(payload.toString());
    });
    const down = () => {
      if (this.closed || this.client !== client) return;
      const wasConnected = this.connected;
      this.connected = false;
      if (this.connectTimer) clearTimeout(this.connectTimer);
      try { client.end(true); } catch { /* ignore */ }
      if (wasConnected) this.opts.onDown?.();
      // لو عمره ما فتح على البروكر ده، جرّب اللي بعده؛ لو كان شغال ووقع
      // استنى ثانية وارجع لنفس البروكر الأول قبل التدوير
      if (!opened) this.brokerIdx++;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.connect(), opened ? 1000 : 300);
    };
    client.on("close", down);
    client.on("error", () => { /* close هيتعامل */ });
  }

  publish(topic: string, payload: string) {
    if (this.closed || !this.client) return;
    // QoS 1: البروكر يأكد الاستلام، والرسالة متضيعش في النص
    this.client.publish(topic, payload, { qos: 1 });
  }

  close() {
    this.closed = true;
    this.connected = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.connectTimer) clearTimeout(this.connectTimer);
    try { this.client?.end(true); } catch { /* ignore */ }
    this.client = null;
  }
}

export const makeClientId = (role: string, key: string) =>
  `qadat-${role}-${key}-${Math.random().toString(36).slice(2, 8)}`;
