import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import gsap from "gsap";
import { GAME_NAME, GAME_TAGLINE, SERVER_CONFIGURED, SERVER_NOT_READY_MSG } from "./config";
import { TILES, SETS, tileRC } from "./game/board";
import {
  type GameState, type TradeOffer, BOT_NAMES, STARTING_CASH,
  createGame, clone, cur, ownedBy, rentOf, buildCost, canBuild, build, sellHouse,
  buy, resolveLanding, declineBuy, executeTrade, surrender, nextTurn, log, nextRentOf, sellProperty, sellValue, PLAYER_COLORS,
} from "./game/engine";
import { playSound, setSoundOn, soundOn } from "./game/sound";
import { botWantsBuy, botDevelop, botSellAssets, botAcceptsTrade } from "./game/bots";
import {
  type RoomState, type Snapshot, type ClientAction, type ClientMessage, type HostMessage,
  type ChatMessage, makeRoomCode, normalizeCode, createRoom, joinRoom, setConnected,
  connectedHumans, canStart, startSeats, backToWaiting, authorizeAction,
  setBotCount, maxBots, MAX_PLAYERS, appendChatMessage, CHAT_MAX_LEN,
} from "./net/room";
import {
  SESSION_KEY, HELLO_RETRY_MS, CONNECT_SLOW_MS, JOIN_TIMEOUT_MS, makeSession, parseSession,
  decideRestore, reviveHostSave, joinTimedOut, type Session,
} from "./net/session";
import {
  ServerLink, Presence, PING_MS, decodeGuestWire, decodeHostWire,
} from "./net/link";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const FLAG_CODE: Record<keyof typeof SETS, string> = {
  BR: "br", EG: "eg", IT: "it", DE: "de", CN: "cn", FR: "fr", UK: "gb", US: "us",
};
const flagImg = (set: keyof typeof SETS) => `https://flagcdn.com/w320/${FLAG_CODE[set]}.png`;
const flagBg = (set: keyof typeof SETS) => {
  const s = SETS[set];
  const stops = s.flag.map((c, k) => `${c} ${k * 100 / s.flag.length}% ${(k + 1) * 100 / s.flag.length}%`).join(",");
  return `linear-gradient(${s.vertical ? "90deg" : "180deg"},${stops})`;
};
const PIPS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
// خريطة خلايا البورد محسوبة مرة واحدة (مش كل رندر)
const CELL_TILE: number[] = Array.from({ length: 121 }, (_, cell) => {
  const r = Math.floor(cell / 11), c = cell % 11;
  return TILES.findIndex((_, i) => { const [tc, tr] = tileRC(i); return tc === c && tr === r; });
});

function storeGet(k: string) { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } }
function storeSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }
function storeRemove(k: string) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
function myClientKey() {
  let k = storeGet("qadat-key");
  if (!k) { k = Math.random().toString(36).slice(2, 12); storeSet("qadat-key", k); }
  return k;
}

// نرد 3D حقيقي: مكعب بست وشوش، بيترمي ويلف ويستقر والوش الصح قدام
// الوشوش: قدام 1، ورا 6، يمين 3، شمال 4، فوق 2، تحت 5 (المقابلين مجموعهم 7)
const DIE_FACES: { n: number; cls: string }[] = [
  { n: 1, cls: "f-front" }, { n: 6, cls: "f-back" },
  { n: 3, cls: "f-right" }, { n: 4, cls: "f-left" },
  { n: 2, cls: "f-top" }, { n: 5, cls: "f-bottom" },
];
// دوران الاستقرار اللي بيجيب كل رقم قدام
const DIE_SETTLE: Record<number, { x: number; y: number }> = {
  1: { x: 0, y: 0 }, 2: { x: -90, y: 0 }, 3: { x: 0, y: -90 },
  4: { x: 0, y: 90 }, 5: { x: 90, y: 0 }, 6: { x: 0, y: 180 },
};
function DicePair({ dice, seq }: { dice: [number, number]; seq: number }) {
  const cubeRefs = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const rot = useRef([{ x: 0, y: 0 }, { x: 0, y: 0 }]);
  const first = useRef(true);
  useEffect(() => {
    dice.forEach((n, d) => {
      const el = cubeRefs[d].current; if (!el) return;
      const s = DIE_SETTLE[n];
      if (first.current || seq === 0 || reducedMotion()) {
        rot.current[d] = { ...s };
        gsap.set(el, { rotationX: s.x, rotationY: s.y, y: 0 });
        return;
      }
      // نكمل من الدوران الحالي ونزود لفات كاملة عشان يستقر على الوش الصح
      const cur = rot.current[d];
      const toX = cur.x + (((s.x - cur.x) % 360) + 360) % 360 + 720 + d * 360;
      const toY = cur.y + (((s.y - cur.y) % 360) + 360) % 360 + 720 + (1 - d) * 360;
      rot.current[d] = { x: toX, y: toY };
      const tl = gsap.timeline({ delay: d * 0.09 });
      tl.fromTo(el, { y: 0 }, { y: -52, duration: 0.34, ease: "power2.out" }, 0)
        .to(el, { y: 0, duration: 0.5, ease: "bounce.out" }, 0.34)
        .to(el, { rotationX: toX, rotationY: toY, duration: 0.84, ease: "power3.out" }, 0);
    });
    first.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);
  return (
    <div className="dice">
      {dice.map((_, d) => (
        <div className="dieScene" key={d}>
          <div className="dieCube" ref={cubeRefs[d]}>
            {DIE_FACES.map((f) => (
              <div key={f.n} className={`dieFace ${f.cls}`}>
                {Array.from({ length: 9 }, (_, k) => (
                  <div key={k} className={`pip ${PIPS[f.n].includes(k) ? "on" : ""}`} />
                ))}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Icon({ kind }: { kind: string }) {
  const paths: Record<string, string> = {
    airport: "M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z",
    utility: "M13 2 4 14h6l-1 8 9-12h-6l1-8z",
    treasure: "M12 2a7 7 0 0 1 7 7c0 2.4-1.2 4.2-2.6 5.6-.9.9-1.4 1.6-1.4 2.4H9c0-.8-.5-1.5-1.4-2.4C6.2 13.2 5 11.4 5 9a7 7 0 0 1 7-7zM9 19h6v2H9z",
    surprise: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z",
    tax: "M19 5l-14 14M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm11 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
    corner: "M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.3 5.9 20.6l1.4-6.8L2.2 9.1l6.9-.8L12 2z",
  };
  return <svg className="tileIcon" viewBox="0 0 24 24" aria-hidden="true"><path d={paths[kind] ?? paths.corner} fill="currentColor" /></svg>;
}

// مباني بتكبر مع التطوير: بيت، عمارات، برج فندق منوّر
function Buildings({ level }: { level: number }) {
  const shapes = [
    "M14 26 L22 18 L30 26 V34 H14 Z",
    "M6 34 V20 H16 V34 Z M20 34 V14 H32 V34 Z",
    "M2 34 V22 H11 V34 Z M14 34 V12 H25 V34 Z M28 34 V18 H38 V34 Z",
    "M1 34 V24 H9 V34 Z M11 34 V16 H20 V34 Z M22 34 V8 H31 V34 Z M33 34 V20 H41 V34 Z",
    "M15 34 V6 L22 2 L29 6 V34 Z M4 34 V22 H12 V34 Z M32 34 V22 H40 V34 Z",
  ];
  const wins: [number, number][][] = [
    [[20, 27]], [[9, 24], [24, 19], [24, 26]],
    [[5, 26], [18, 17], [18, 24], [32, 23]],
    [[14, 21], [25, 14], [25, 21], [36, 25]],
    [[20, 10], [20, 16], [20, 22], [20, 28], [7, 27], [35, 27]],
  ];
  return (
    <svg className="buildings" viewBox="0 0 44 36" aria-hidden="true">
      <path d={shapes[level - 1]} fill="rgba(6,24,28,.88)" stroke="rgba(255,255,255,.55)" strokeWidth="1" />
      {wins[level - 1].map(([x, y], k) => (
        <rect key={k} x={x} y={y} width="3" height="4" fill="#FFD76A" />
      ))}
    </svg>
  );
}

// فلوس بتتعد طالعة/نازلة + رقم طاير وعملات عند أي تغيير
function Cash({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const prev = useRef(value);
  const obj = useRef({ v: value });
  useEffect(() => {
    if (reducedMotion()) { setShown(value); obj.current.v = value; prev.current = value; return; }
    gsap.to(obj.current, {
      v: value, duration: 0.45, ease: "power2.out",
      onUpdate: () => setShown(Math.round(obj.current.v)),
    });
    prev.current = value;
  }, [value]);
  return <span className={`pcash ${shown < 0 ? "negative" : ""}`}>${shown.toLocaleString()}</span>;
}

interface Floater { id: number; text: string; good: boolean }
const PlayerCard = memo(function PlayerCard({ p, active, propsCount, isMe }: {
  p: GameState["players"][number]; active: boolean; propsCount: number; isMe: boolean;
}) {
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const prevCash = useRef(p.cash);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const diff = p.cash - prevCash.current;
    prevCash.current = p.cash;
    if (diff === 0 || reducedMotion()) return;
    const id = Date.now() + Math.random();
    setFloaters((f) => [...f, { id, text: `${diff > 0 ? "+" : "-"}$${Math.abs(diff).toLocaleString()}`, good: diff > 0 }]);
    // عملات بتطير من كارت اللاعب
    const host = ref.current;
    if (host) {
      for (let i = 0; i < 4; i++) {
        const coin = document.createElement("span");
        coin.className = "coin";
        host.appendChild(coin);
        gsap.fromTo(coin,
          { x: 0, y: 0, opacity: 1, scale: gsap.utils.random(0.6, 1.1) },
          {
            x: gsap.utils.random(-70, 70), y: gsap.utils.random(-90, -30),
            rotation: gsap.utils.random(-180, 180), opacity: 0,
            duration: gsap.utils.random(1.2, 1.7), ease: "power2.out",
            onComplete: () => coin.remove(),
          });
      }
    }
    const t = setTimeout(() => setFloaters((f) => f.filter((x) => x.id !== id)), 3400);
    return () => clearTimeout(t);
  }, [p.cash]);
  useEffect(() => {
    if (active && ref.current && !reducedMotion()) {
      gsap.fromTo(ref.current, { scale: 1 }, { scale: 1.025, duration: 0.22, yoyo: true, repeat: 1, ease: "power2.out" });
    }
  }, [active]);
  return (
    <div ref={ref} id={`player-${p.id}`} className={`player ${active ? "active" : ""}`}
      style={{ opacity: p.alive ? 1 : 0.4, borderInlineStart: `6px solid ${p.color}`, ["--pc" as string]: p.color }}>
      <span className="avatar" style={{ background: p.color, boxShadow: `0 0 0 3px #0A2126, 0 0 0 5px ${p.color}` }}><i /><i /></span>
      <span className="pinfo">
        <span className="pname">{p.name}{isMe ? " (انت)" : ""}{p.prison ? " · في السجن" : ""}
          {p.disconnected && <span className="disc">disconnected · غير متصل</span>}</span>
        <Cash value={p.cash} />
      </span>
      <span className="pprops">{propsCount} بلد</span>
      {floaters.map((f) => (
        <span key={f.id} className={`floater ${f.good ? "good" : "bad"}`}>{f.text}</span>
      ))}
    </div>
  );
}, (a, b) => a.active === b.active && a.propsCount === b.propsCount && a.isMe === b.isMe
  && a.p.cash === b.p.cash && a.p.name === b.p.name && a.p.alive === b.p.alive
  && a.p.prison === b.p.prison && a.p.disconnected === b.p.disconnected && a.p.color === b.p.color);

// احتفال الفايز: كونفيتي مرسوم بـ GSAP
function Confetti() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host || reducedMotion()) return;
    const colors = ["#3DDC97", "#FFC24B", "#FF6B57", "#00B8A9", "#EAF6F2"];
    for (let i = 0; i < 90; i++) {
      const piece = document.createElement("span");
      piece.className = "confetti";
      piece.style.background = colors[i % colors.length];
      piece.style.left = `${gsap.utils.random(0, 100)}%`;
      host.appendChild(piece);
      gsap.fromTo(piece,
        { y: -30, rotation: 0, opacity: 1 },
        {
          y: window.innerHeight * 0.9, x: gsap.utils.random(-120, 120),
          rotation: gsap.utils.random(360, 900), opacity: 0.9,
          duration: gsap.utils.random(2.2, 3.8), delay: gsap.utils.random(0, 0.7),
          ease: "power1.in", repeat: -1, repeatDelay: gsap.utils.random(0.2, 1.2),
        });
    }
    return () => { gsap.killTweensOf(host.children); host.innerHTML = ""; };
  }, []);
  return <div className="confettiWrap" ref={ref} aria-hidden="true" />;
}

// مودال بيدخل بحركة ناعمة
function Modal({ children, wide, winner }: { children: React.ReactNode; wide?: boolean; winner?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && !reducedMotion()) {
      gsap.fromTo(ref.current,
        { y: 34, scale: 0.92, opacity: 0, rotateX: 6 },
        { y: 0, scale: 1, opacity: 1, rotateX: 0, duration: 0.45, ease: "back.out(1.6)", transformPerspective: 700 });
    }
  }, []);
  return (
    <div className="overlay">
      {winner && <Confetti />}
      <div className={`modal ${wide ? "wide" : ""} ${winner ? "winner" : ""}`} ref={ref}>{children}</div>
    </div>
  );
}

// المؤقت بيتحسب محليًا عند كل عميل من وقت النهاية، من غير ما يعيد رندر اللعبة كلها
function TimerBar({ endsAt }: { endsAt: number }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
  useEffect(() => {
    const upd = () => setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    upd();
    const iv = setInterval(upd, 500);
    return () => clearInterval(iv);
  }, [endsAt]);
  return (
    <div className="timerWrap">
      <div className="timerBar"><div className="timerFill"
        style={{ width: `${Math.min(100, left / 60 * 100)}%`, background: left <= 10 ? "var(--coral)" : "var(--mint)" }} /></div>
      <div className="timerRow"><span>{left}s</span></div>
    </div>
  );
}

interface HostCtx {
  link: ServerLink | null;
  presence: Presence;
  room: RoomState;
  game: GameState | null;
  timer: Snapshot["timer"];
  offer: TradeOffer | null;
  chat: ChatMessage[];
  diceSeq: number;
  focusTile: number;
  busy: boolean;
  grantUsed: boolean;
  pendingDouble: boolean;
  negativeSeq: number;
  botTimer: ReturnType<typeof setTimeout> | null;
  tick: ReturnType<typeof setInterval> | null;
  presenceTick: ReturnType<typeof setInterval> | null;
}

interface GuestCtx {
  link: ServerLink | null; code: string; name: string;
  leaving: boolean; joinedOnce: boolean; restored: boolean;
  startedAt: number; lastSnapAt: number;
  helloTimer: ReturnType<typeof setInterval> | null;
  pingTimer: ReturnType<typeof setInterval> | null;
  tick: ReturnType<typeof setInterval> | null;
}

export default function App() {
  const myKey = useRef(myClientKey()).current;
  const [name, setName] = useState(storeGet("qadat-name") || "");
  const [mode, setMode] = useState<"home" | "host" | "guest">("home");
  const [choice, setChoice] = useState<"create" | "join">(
    new URLSearchParams(location.search).get("room") ? "join" : "create",
  );
  const inviteCode = normalizeCode(new URLSearchParams(location.search).get("room") ?? "");
  const [joinCode, setJoinCode] = useState(inviteCode);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [hostGone, setHostGone] = useState(false);
  const [copied, setCopied] = useState(false);
  const [muted, setMuted] = useState(!soundOn);
  const [selected, setSelected] = useState(9);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [banner, setBanner] = useState<{ text: string; color: string; key: number; big?: boolean; flagSet?: keyof typeof SETS } | null>(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatSeenId, setChatSeenId] = useState<number | null>(null);
  const hostRef = useRef<HostCtx | null>(null);
  const guestRef = useRef<GuestCtx | null>(null);
  const [joinFailed, setJoinFailed] = useState<{ code: string; name: string } | null>(null);
  const [createFailed, setCreateFailed] = useState(false);
  const [connectingSlow, setConnectingSlow] = useState(false);
  const savedGuestRef = useRef("");
  const hostSaveAt = useRef(0);
  const hostSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);

  const screen = !snap ? "home" : snap.room.phase === "waiting" ? "waiting" : "game";
  // أول ما الصفحة تفتح: لو في جلسة محفوظة (ريفريش) ارجع لنفس الأوضة ومكانك،
  // ولو ده لينك دعوة لأوضة تانية ادخلها على طول من غير ما تكتب الكود.
  const autoJoined = useRef(false);
  useEffect(() => {
    if (autoJoined.current) return;
    autoJoined.current = true;
    if (!SERVER_CONFIGURED) { setError(SERVER_NOT_READY_MSG); return; }
    const session = parseSession(storeGet(SESSION_KEY));
    const plan = decideRestore(session, inviteCode, name);
    if (plan.kind === "host") {
      setName(plan.session.name);
      createRoomServer(plan.session);
    } else if (plan.kind === "guest") {
      setName(plan.name);
      joinRoomServer(plan.code, plan.name, plan.restored);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // الاتصال بطيء: بعد ثواني نقول كده بدل «استنى» المبهمة
  useEffect(() => {
    if (!connecting) { setConnectingSlow(false); return; }
    const t = setTimeout(() => setConnectingSlow(true), CONNECT_SLOW_MS);
    return () => clearTimeout(t);
  }, [connecting]);
  // احفظ حالة الهوست قبل ما الصفحة تقفل/تتخفى عشان الريفريش ميضيعش اللعبة
  useEffect(() => {
    const save = () => { if (hostRef.current) persistHost(hostRef.current, true); };
    const onVis = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("beforeunload", save);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("beforeunload", save);
      document.removeEventListener("visibilitychange", onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // انتقال ناعم بين الشاشات
  useEffect(() => {
    if (screenRef.current && !reducedMotion()) {
      gsap.fromTo(screenRef.current, { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" });
    }
  }, [screen]);

  // الكارت مبيفتحش ولا يتبدل لوحده أبدًا: يظهر بس لما اللاعب يدوس على بلد بإيده
  // ويفضل على نفس البلد لحد ما يقفله أو يدوس بلد تانية.
  // القفل بالدوس في أي حتة بره الكارت (الإكس شغال كمان).
  useEffect(() => {
    if (!sheetOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest(".tileSheet")) setSheetOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [sheetOpen]);

  // عدّاد رسايل الشات الجديدة وانت قافله؛ أول مرة منعدّش القديم
  const chatMsgs = snap?.chat ?? [];
  const lastChatId = chatMsgs[chatMsgs.length - 1]?.id ?? 0;
  useEffect(() => {
    if (chatSeenId === null && snap) setChatSeenId(lastChatId);
    else if (chatOpen && chatSeenId !== lastChatId) setChatSeenId(lastChatId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap, chatOpen, lastChatId]);
  const chatUnread = chatOpen || chatSeenId === null ? 0
    : chatMsgs.filter((m) => m.id > chatSeenId && m.key !== myKey).length;

  // القطعة تنساب على طول لمكانها الجديد في حركة واحدة ناعمة على مسار البورد
  const posKey = snap?.game?.players.map((p) => p.pos).join(",");
  const prevPos = useRef<number[]>([]);
  useLayoutEffect(() => {
    const players = snap?.game?.players ?? [];
    players.forEach((p, k) => {
      const from = prevPos.current[k];
      if (from === undefined || from === p.pos || reducedMotion()) return;
      const el = document.getElementById(`token-${p.id}`);
      if (!el) return;
      const off = [[-13, -13], [13, -13], [-13, 13], [13, 13]][k % 4];
      const pt = (pos: number) => {
        const [c, r] = tileRC(pos);
        return { x: (c + 0.5) / 11 * 100, y: (r + 0.5) / 11 * 100 };
      };
      const dist = (p.pos - from + 40) % 40;
      const path = dist > 0 && dist <= 12
        ? Array.from({ length: dist + 1 }, (_, i) => pt((from + i) % 40))
        : [pt(from), pt(p.pos)];
      const segLens = path.slice(1).map((q, i) => Math.hypot(q.x - path[i].x, q.y - path[i].y));
      const total = segLens.reduce((s, v) => s + v, 0) || 1;
      const dur = Math.min(0.95, 0.45 + dist * 0.045);
      const state = { t: 0 };
      gsap.killTweensOf(el);
      gsap.to(state, {
        t: 1, duration: dur, ease: "power2.inOut",
        onUpdate: () => {
          let d = state.t * total, i = 0;
          while (i < segLens.length - 1 && d > segLens[i]) { d -= segLens[i]; i++; }
          const f = segLens[i] ? d / segLens[i] : 0;
          const x = path[i].x + (path[i + 1].x - path[i].x) * f;
          const y = path[i].y + (path[i + 1].y - path[i].y) * f;
          el.style.left = `calc(${x}% + ${off[0]}px)`;
          el.style.top = `calc(${y}% + ${off[1]}px)`;
          const lift = Math.sin(state.t * Math.PI);
          el.style.transform = `translate(-50%,-50%) translateY(${-10 * lift}px) scale(${1 + 0.15 * lift})`;
        },
        onComplete: () => { el.style.transform = ""; },
      });
    });
    prevPos.current = players.map((p) => p.pos);
  }, [posKey]); // eslint-disable-line

  const prevDiceSeq = useRef(0);
  useEffect(() => {
    const seq = snap?.diceSeq ?? 0;
    if (seq > 0 && seq !== prevDiceSeq.current) playSound("dice");
    prevDiceSeq.current = seq;
  }, [snap?.diceSeq]);
  const prevPhase = useRef<string>("");
  useEffect(() => {
    const ph = snap?.game?.phase ?? "";
    if (ph === "over" && prevPhase.current !== "over") playSound("win");
    prevPhase.current = ph;
  }, [snap?.game?.phase]);

  // إظهار الشراء والتطوير ونقل الملكية عند الكل: بانر + نبضة خانة + عملات طايرة
  const prevProps = useRef<{ owner: number; houses: number }[] | null>(null);
  useEffect(() => {
    const g = snap?.game;
    if (!g) { prevProps.current = null; return; }
    const prev = prevProps.current;
    prevProps.current = g.props.map((p) => ({ ...p }));
    if (!prev) return;
    // احتفال إكمال مجموعة كاملة (شراء أو ديل)
    for (const setId of Object.keys(SETS) as (keyof typeof SETS)[]) {
      const idxs = TILES.map((t, i) => (t.set === setId ? i : -1)).filter((i) => i >= 0);
      const afterOwner = g.props[idxs[0]].owner;
      if (afterOwner < 0 || !idxs.every((i) => g.props[i].owner === afterOwner)) continue;
      if (idxs.every((i) => prev[i].owner === afterOwner)) continue;
      const owner = g.players[afterOwner];
      playSound("set");
      setBanner({ text: `${owner.name} أكمل مجموعة ${SETS[setId].label} كلها`, color: owner.color, key: Date.now(), big: true, flagSet: setId });
      if (!reducedMotion()) {
        idxs.forEach((i, k) => {
          const el = document.getElementById(`tile-${i}`);
          if (!el) return;
          el.style.setProperty("--glow", owner.color);
          el.classList.add("setGlow");
          gsap.timeline({ delay: k * 0.16 })
            .to(el, { scale: 1.28, duration: 0.2, ease: "power2.out" })
            .to(el, { scale: 1, duration: 0.4, ease: "elastic.out(1, 0.5)" });
          setTimeout(() => el.classList.remove("setGlow"), 2000);
        });
        // كونفيتي خفيف قصير
        for (let c = 0; c < 42; c++) {
          const piece = document.createElement("span");
          piece.className = "confetti";
          piece.style.background = [owner.color, "#FFC24B", "#3DDC97", "#EAF6F2"][c % 4];
          piece.style.left = `${gsap.utils.random(0, 100)}%`;
          piece.style.position = "fixed"; piece.style.top = "-20px"; piece.style.zIndex = "59";
          document.body.appendChild(piece);
          gsap.to(piece, {
            y: window.innerHeight * 0.75, x: gsap.utils.random(-90, 90),
            rotation: gsap.utils.random(360, 720), opacity: 0,
            duration: gsap.utils.random(1.1, 1.7), delay: gsap.utils.random(0, 0.3),
            ease: "power1.in", onComplete: () => piece.remove(),
          });
        }
      }
      return;
    }
    for (let i = 0; i < g.props.length; i++) {
      const before = prev[i], after = g.props[i];
      if (before.owner === after.owner && before.houses === after.houses) continue;
      if (before.owner >= 0 && after.owner === -1) {
        const seller = g.players[before.owner];
        playSound("sell");
        setBanner({ text: `${seller.name} باع ${TILES[i].name} للبنك`, color: seller.color, key: Date.now() });
        break;
      }
      const owner = after.owner >= 0 ? g.players[after.owner] : null;
      if (!owner) continue;
      const bought = before.owner === -1 && after.owner >= 0;
      const developed = before.owner === after.owner && after.houses > before.houses;
      const transferred = before.owner >= 0 && after.owner >= 0 && before.owner !== after.owner;
      if (!bought && !developed && !transferred) continue;
      const text = bought
        ? `${owner.name} اشترى ${TILES[i].name} بـ $${TILES[i].price}`
        : developed
          ? `${owner.name} طوّر ${TILES[i].name}${after.houses === 5 ? " وبقى فندق" : ""}`
          : `${TILES[i].name} بقت بتاعة ${owner.name}`;
      playSound(bought ? "buy" : developed ? (after.houses === 5 ? "hotel" : "develop") : "buy");
      setBanner({ text, color: owner.color, key: Date.now() });
      if (!reducedMotion()) {
        const tileEl = document.getElementById(`tile-${i}`);
        if (tileEl) gsap.timeline()
          .to(tileEl, { scale: 1.22, duration: 0.18, ease: "power2.out" })
          .to(tileEl, { scale: 1, duration: 0.35, ease: "elastic.out(1, 0.55)" });
        // عملات من كارت اللاعب للخانة
        const fromEl = document.getElementById(`player-${owner.id}`);
        if (fromEl && tileEl) {
          const a = fromEl.getBoundingClientRect(), b = tileEl.getBoundingClientRect();
          for (let c = 0; c < 6; c++) {
            const coin = document.createElement("span");
            coin.className = "flyCoin";
            document.body.appendChild(coin);
            gsap.fromTo(coin,
              { x: a.left + a.width / 2, y: a.top + a.height / 2, opacity: 1, scale: 1 },
              {
                x: b.left + b.width / 2 + gsap.utils.random(-14, 14),
                y: b.top + b.height / 2 + gsap.utils.random(-10, 10),
                opacity: 0.9, scale: 0.7, duration: 0.65, delay: c * 0.06,
                ease: "power2.inOut", onComplete: () => coin.remove(),
              });
          }
        }
      }
      break;
    }
  }, [snap?.game]); // eslint-disable-line
  const prevLogTop = useRef("");
  useEffect(() => {
    const top = snap?.game?.log[0] ?? "";
    if (top && top !== prevLogTop.current && (top.includes("عملوا ديل") || top.includes("رفض الديل"))) {
      const actor = snap!.game!.players.find((p) => top.startsWith(p.name));
      setBanner({ text: top, color: actor?.color ?? "#FFC24B", key: Date.now() });
    }
    prevLogTop.current = top;
  }, [snap?.game?.log]); // eslint-disable-line
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), banner.big ? 3400 : 2600);
    return () => clearTimeout(t);
  }, [banner]);

  const game = snap?.game ?? null;
  const me = game?.players.find((p) => p.key === myKey) ?? null;
  const myTurn = !!game && !!me && game.turn === me.id && me.alive && game.phase !== "over";
  useEffect(() => {
    const btn = document.querySelector(".rollBtn");
    if (btn && myTurn && game?.phase === "roll" && !reducedMotion()) {
      const tween = gsap.to(btn, { scale: 1.06, duration: 0.55, yoyo: true, repeat: -1, ease: "sine.inOut" });
      return () => { tween.kill(); gsap.set(btn, { scale: 1 }); };
    }
  }, [myTurn, game?.phase]);

  // ---------- حفظ الجلسة (ريفريش يرجّعك مكانك) ----------
  function persistHost(h: HostCtx, force = false) {
    const write = () => {
      hostSaveAt.current = Date.now();
      const admin = h.room.members.find((m) => m.admin);
      storeSet(SESSION_KEY, JSON.stringify(makeSession(
        "host", h.room.code, admin?.name ?? name.trim(), myKey,
        {
          room: structuredClone(h.room), game: h.game ? clone(h.game) : null,
          timer: { ...h.timer }, offer: h.offer ? { ...h.offer } : null,
          chat: [...h.chat], diceSeq: h.diceSeq, focusTile: h.focusTile,
          pendingDouble: h.pendingDouble, grantUsed: h.grantUsed,
        },
      )));
    };
    if (force || Date.now() - hostSaveAt.current >= 400) { write(); return; }
    if (!hostSaveTimer.current) {
      hostSaveTimer.current = setTimeout(() => {
        hostSaveTimer.current = null;
        if (hostRef.current) persistHost(hostRef.current, true);
      }, 450);
    }
  }
  function persistGuest(code: string, guestName: string) {
    const sig = `${code}:${guestName}`;
    if (savedGuestRef.current === sig) return;
    savedGuestRef.current = sig;
    storeSet(SESSION_KEY, JSON.stringify(makeSession("guest", code, guestName, myKey)));
  }
  function putRoomInUrl(code: string) {
    history.replaceState(null, "", `${location.pathname}?room=${code}`);
  }

  // ---------- الهوست ----------
  function makeSnapshot(h: HostCtx): Snapshot {
    return {
      type: "snapshot", room: structuredClone(h.room), game: h.game ? clone(h.game) : null,
      timer: { ...h.timer }, offer: h.offer ? { ...h.offer } : null,
      chat: [...h.chat], diceSeq: h.diceSeq, focusTile: h.focusTile,
    };
  }
  function broadcast() {
    const h = hostRef.current; if (!h) return;
    const snapshot = makeSnapshot(h);
    setSnap(snapshot);
    h.link?.sendHost(snapshot);
    persistHost(h);
  }

  function resetTimer(h: HostCtx) {
    h.timer = { endsAt: Date.now() + 60000, grant: null, grantEndsAt: 0 };
    h.grantUsed = false;
  }

  function beginTurn(h: HostCtx) {
    resetTimer(h);
    broadcast();
    const g = h.game; if (!g || g.phase === "over") return;
    const p = cur(g);
    if (p.cash < 0) {
      // دوره واقف وهو سالب لحد ما يرجع موجب أو ينسحب؛ البوت بيبيع عشان يرجع
      if (p.bot) scheduleBotRecovery(h);
      return;
    }
    if (p.skip > 0) {
      setTimeout(() => {
        if (!h.game || h.game.phase === "over") return;
        const gg = clone(h.game); const pp = cur(gg);
        if (pp.skip > 0) { pp.skip--; log(gg, `${pp.name} هيضيع الدور ده (إجازة)`); h.game = gg; }
        endTurn(h);
      }, 500);
      return;
    }
    if (p.bot) scheduleBotRoll(h);
  }

  function endTurn(h: HostCtx) {
    if (!h.game) return;
    h.pendingDouble = false;
    const g = clone(h.game); nextTurn(g); h.game = g;
    beginTurn(h);
  }

  function scheduleBotRoll(h: HostCtx) {
    if (h.botTimer) clearTimeout(h.botTimer);
    h.botTimer = setTimeout(() => {
      const gg = h.game; const bp = gg?.players[gg.turn];
      if (gg && bp?.bot && bp.prison > 0 && bp.cash > 400) {
        const g2 = clone(gg); const p2 = g2.players[bp.id];
        p2.cash -= 50; p2.prison = 0;
        log(g2, `${p2.name} دفع $50 وطلع من السجن`);
        h.game = g2; broadcast();
      }
      void hostRoll(h);
    }, 600);
  }

  function afterAction(h: HostCtx) {
    const g = h.game; if (!g) return;
    if (g.phase === "over") { broadcast(); return; }
    const p = cur(g);
    if (p.bot && p.cash >= 0) { const gg = clone(g); botDevelop(gg, p.id); h.game = gg; }
    if (!h.pendingDouble && p.alive) {
      // مرحلة إنهاء اللعب: يقدر يطوّر/يديل وبعدين يدوس انهي اللعب.
      // لو رصيده سالب دوره بيقف هنا: مينهيش غير لما يرجع موجب أو ينسحب.
      const gg = clone(h.game!); gg.phase = "end"; h.game = gg;
      broadcast();
      if (p.bot) {
        if (p.cash < 0) scheduleBotRecovery(h);
        else {
          const turnId = p.id;
          setTimeout(() => {
            if (h.game && h.game.phase === "end" && h.game.turn === turnId
              && cur(h.game).cash >= 0) endTurn(h);
          }, 550);
        }
      }
      return;
    }
    if (h.pendingDouble && p.alive) {
      h.pendingDouble = false;
      const gg = clone(h.game!); gg.phase = "roll"; log(gg, `${p.name} هيرمي تاني عشان جاب دبل`); h.game = gg;
      resetTimer(h);
      broadcast();
      // وهو سالب ميرميش غير لما يرجع موجب
      if (p.bot) { if (p.cash < 0) scheduleBotRecovery(h); else scheduleBotRoll(h); }
      return;
    }
    endTurn(h);
  }

  // البوت السالب في دوره: يبيع بيوت وبلاد عشان يرجع موجب، ولو معرفش ينسحب
  // بدل ما اللعبة تعلق. لو حد سلفه/اشترى منه بديل قبل ما يبيع، بيكمل دوره.
  function scheduleBotRecovery(h: HostCtx) {
    const seq = ++h.negativeSeq;
    setTimeout(() => {
      const g0 = h.game;
      if (!g0 || g0.phase === "over" || seq !== h.negativeSeq) return;
      const bot = cur(g0);
      if (!bot.bot || !bot.alive) return;
      if (bot.cash >= 0) { resumeBotTurn(h); return; }
      const g = clone(g0);
      botSellAssets(g, bot.id);
      if (g.players[bot.id].cash >= 0) {
        h.game = g; broadcast(); resumeBotTurn(h); return;
      }
      surrender(g, bot.id);
      h.game = g;
      if (g.phase === "over") broadcast(); else endTurn(h);
    }, 1000);
  }

  function resumeBotTurn(h: HostCtx) {
    const g = h.game; if (!g || g.phase === "over") return;
    const p = cur(g);
    if (!p.bot || p.cash < 0) return;
    if (g.phase === "roll") beginTurn(h);
    else if (g.phase === "end") {
      const turnId = p.id;
      setTimeout(() => {
        if (h.game && h.game.phase === "end" && h.game.turn === turnId
          && cur(h.game).cash >= 0) endTurn(h);
      }, 550);
    }
  }

  async function hostRoll(h: HostCtx) {
    const g0 = h.game;
    if (!g0 || h.busy || g0.phase !== "roll" || cur(g0).cash < 0) return;
    h.busy = true;
    const d1 = 1 + Math.floor(Math.random() * 6), d2 = 1 + Math.floor(Math.random() * 6);
    let g = clone(g0);
    g.lastDice = [d1, d2];
    h.diceSeq++;
    h.game = g;
    broadcast(); // النرد بيتلف عند الكل
    await sleep(880);
    g = clone(h.game!);
    const pl = cur(g);
    log(g, `${pl.name} رمى ${d1}+${d2}=${d1 + d2}${d1 === d2 ? " (دبل)" : ""}`);
    if (pl.prison > 0) {
      if (d1 === d2) { pl.prison = 0; log(g, `${pl.name} جاب دبل وطلع من السجن`); }
      else {
        pl.prison--; log(g, `${pl.name} لسه في السجن`);
        h.game = g; h.busy = false; broadcast();
        await sleep(320); afterAction(h); return;
      }
    }
    if (d1 === d2) {
      g.doubles++;
      if (g.doubles >= 3) {
        pl.pos = 10; pl.prison = 2; g.doubles = 0; h.pendingDouble = false;
        log(g, `${pl.name} جاب 3 دبل ورا بعض، راح السجن`);
        h.game = g; h.focusTile = 10; h.busy = false; broadcast();
        await sleep(320); afterAction(h); return;
      }
    } else g.doubles = 0;
    h.pendingDouble = d1 === d2;
    const from = pl.pos, steps = d1 + d2;
    pl.pos = (from + steps) % 40;
    h.game = g; broadcast(); // القطعة تنساب عند الكل في حركة واحدة
    await sleep(Math.min(950, 450 + steps * 45));
    g = clone(h.game!);
    const pp = cur(g);
    const raw = from + steps;
    if (raw >= 40 && pp.pos !== 0) { pp.cash += 200; log(g, `${pp.name} عدّى البداية +$200`); }
    if (pp.pos === 0) { pp.cash += 300; log(g, `${pp.name} وقف على البداية +$300`); }
    const res = resolveLanding(g, pp.id, steps);
    h.focusTile = pp.pos;
    if (res === "buyPrompt") {
      g.phase = "buy";
      h.game = g; h.busy = false; broadcast();
      if (pp.bot) {
        await sleep(500);
        const g2 = clone(h.game!);
        if (g2.phase !== "buy") return;
        if (botWantsBuy(g2, pp.id, pp.pos)) buy(g2, pp.id, pp.pos);
        else declineBuy(g2, pp.id);
        h.game = g2; broadcast();
        afterAction(h);
      }
      return;
    }
    h.game = g; h.busy = false; broadcast();
    afterAction(h);
  }

  function forceEndTurn(h: HostCtx) {
    const g = h.game; if (!g || g.phase === "over") return;
    if (cur(g).cash < 0) return; // دوره واقف وهو سالب، الوقت ميطلعوش
    const gg = clone(g);
    log(gg, "الوقت خلص، الدور هيعدي");
    if (gg.phase === "buy") declineBuy(gg, gg.turn);
    h.game = gg; h.pendingDouble = false;
    if (gg.phase === "over") broadcast();
    else endTurn(h);
  }

  function hostTick(h: HostCtx) {
    const g = h.game;
    if (!g || h.room.phase !== "playing" || g.phase === "over" || h.busy) return;
    if (cur(g).cash < 0) return; // التايمر واقف طول ما صاحب الدور سالب
    const now = Date.now();
    if (!h.timer.grant && now > h.timer.endsAt) {
      if (!h.grantUsed) {
        h.timer.grant = "time"; h.timer.grantEndsAt = now + 10000;
        const gg = clone(g); log(gg, "وقت الدور خلص"); h.game = gg;
        broadcast();
      } else forceEndTurn(h);
    } else if (h.timer.grant === "time" && now > h.timer.grantEndsAt) {
      forceEndTurn(h);
    } else if (h.timer.grant === "disc" && now > h.timer.endsAt + 10000) {
      forceEndTurn(h);
    }
  }

  function hostDispatch(h: HostCtx, actorKey: string, action: ClientAction) {
    if (!authorizeAction(h.room, h.game, actorKey, action)) return;
    const actor = h.game?.players.find((p) => p.key === actorKey);
    switch (action.kind) {
      case "setBots": {
        setBotCount(h.room, action.botCount);
        broadcast();
        return;
      }
      case "start": {
        h.room.members = h.room.members.filter((m) => m.connected || m.admin);
        setBotCount(h.room, action.botCount);
        h.room.phase = "playing";
        h.game = createGame(startSeats(h.room, BOT_NAMES));
        h.offer = null; h.diceSeq = 0; h.focusTile = 9; h.pendingDouble = false;
        beginTurn(h);
        return;
      }
      case "playAgain": {
        backToWaiting(h.room);
        h.game = null; h.offer = null; h.pendingDouble = false;
        broadcast();
        return;
      }
      case "chat": {
        // كتابة حرة: الهوست بيتحقق إن الباعث عضو في الأوضة (authorizeAction)
        // وبينضّف النص ويحط الاسم واللون من عنده، مش من كلام الباعث
        const member = h.room.members.find((m) => m.key === actorKey);
        if (!member) return;
        const player = h.game?.players.find((pl) => pl.key === actorKey && !pl.bot);
        const color = player?.color
          ?? PLAYER_COLORS[h.room.members.indexOf(member) % PLAYER_COLORS.length];
        const next = appendChatMessage(h.chat,
          { key: actorKey, name: member.name, color }, action.text);
        if (!next) return;
        h.chat = next;
        broadcast();
        return;
      }
      case "grant": {
        if (!h.timer.grant || !h.game) return;
        const g = clone(h.game);
        if (h.timer.grant === "disc") {
          h.timer.endsAt = Math.max(h.timer.endsAt, Date.now()) + 60000;
          log(g, "اديناله دقيقة زيادة عشان يرجع");
        } else {
          h.timer.endsAt = Date.now() + 120000;
          h.grantUsed = true;
          log(g, "حد اداله دقيقتين زيادة");
        }
        h.timer.grant = null;
        h.game = g; broadcast();
        return;
      }
      case "roll": void hostRoll(h); return;
      case "payPrison": {
        if (!h.game || !actor || actor.prison <= 0 || actor.cash < 50) return;
        const g = clone(h.game);
        const pl = g.players[actor.id];
        pl.cash -= 50; pl.prison = 0;
        log(g, `${pl.name} دفع $50 وطلع من السجن`);
        h.game = g; broadcast();
        return;
      }
      case "endTurn": {
        if (h.game?.phase === "end") endTurn(h);
        return;
      }
      case "buy": case "decline": {
        if (!h.game || !actor) return;
        const g = clone(h.game);
        if (action.kind === "buy") buy(g, actor.id, cur(g).pos);
        else declineBuy(g, actor.id);
        h.game = g; broadcast();
        afterAction(h);
        return;
      }
      case "build": case "sellHouse": case "sellProperty": {
        if (!h.game || !actor) return;
        const g = clone(h.game);
        if (action.kind === "build") build(g, actor.id, action.tile);
        else if (action.kind === "sellHouse") sellHouse(g, actor.id, action.tile);
        else sellProperty(g, actor.id, action.tile);
        h.game = g; broadcast();
        return;
      }
      case "tradeOffer": {
        if (!h.game || !actor) return;
        const offer: TradeOffer = { ...action.offer, from: actor.id };
        const target = h.game.players[offer.to];
        if (!target?.alive) return;
        h.offer = offer; broadcast();
        if (target.bot) {
          setTimeout(() => {
            if (!h.game || h.offer !== offer) return;
            const g = clone(h.game);
            if (botAcceptsTrade(g, offer)) executeTrade(g, offer);
            else log(g, `${target.name} رفض الديل`);
            h.offer = null; h.game = g; broadcast();
            resumeBotTurn(h); // لو الديل رجّع صاحب الدور موجب، يكمل
          }, 500);
        }
        return;
      }
      case "tradeRespond": {
        if (!h.game || !actor || !h.offer || h.offer.to !== actor.id) return;
        const g = clone(h.game);
        if (action.accept) executeTrade(g, h.offer);
        else log(g, `${actor.name} رفض الديل`);
        h.offer = null; h.game = g; broadcast();
        resumeBotTurn(h); // سلفة/بيع بلد رجّع البوت موجب؟ يكمل دوره
        return;
      }
      case "surrender": {
        if (!h.game || !actor || actor.cash >= 0) return;
        const g = clone(h.game);
        const wasTurn = g.turn === actor.id;
        surrender(g, actor.id);
        h.game = g; h.negativeSeq++;
        if (g.phase === "over") broadcast();
        else if (wasTurn) endTurn(h);
        else broadcast();
        return;
      }
    }
  }

  function markGuestGone(h: HostCtx, guestKey: string) {
    setConnected(h.room, guestKey, false);
    if (h.game) {
      const g = clone(h.game);
      const player = g.players.find((p) => p.key === guestKey);
      if (player && player.alive && !player.disconnected) {
        player.disconnected = true;
        log(g, `${player.name} طلع من اللعبة · disconnected`);
        if (g.turn === player.id && g.phase !== "over" && !h.timer.grant) {
          h.timer.grant = "disc";
          h.timer.grantEndsAt = h.timer.endsAt + 10000;
        }
        h.game = g;
      }
    }
    broadcast();
  }

  // أي رسالة من ضيف = هو حاضر. hello بيدخّله/يرجّعه مكانه ويرد snapshot فورًا.
  function hostOnGuest(h: HostCtx, raw: string) {
    const wire = decodeGuestWire(raw);
    if (!wire) return;
    const msg = wire.msg;
    if (msg.type === "ping") {
      h.presence.seen(wire.from);
      const member = h.room.members.find((m) => m.key === wire.from);
      if (member && !member.connected) {
        setConnected(h.room, wire.from, true);
        if (h.game) {
          const g = clone(h.game);
          const player = g.players.find((p) => p.key === wire.from);
          if (player?.disconnected) {
            player.disconnected = false;
            log(g, `${player.name} رجع اللعبة`);
            if (h.timer.grant === "disc" && g.turn === player.id) h.timer.grant = null;
            h.game = g;
          }
        }
        broadcast();
      }
      return;
    }
    if (msg.type === "hello") {
      const guestName = (msg.name || "").trim() || "صاحبنا";
      const res = joinRoom(h.room, { key: msg.key, name: guestName });
      if (!res.ok) {
        h.link?.sendHost({ type: "reject", reason: res.reason } satisfies HostMessage, msg.key);
        return;
      }
      const member = h.room.members.find((m) => m.key === msg.key)
        ?? h.room.members.find((m) => m.name === guestName && m.connected);
      const guestKey = member?.key ?? msg.key;
      h.presence.seen(guestKey);
      if (h.game) {
        const g = clone(h.game);
        const player = g.players.find((p) => p.key === guestKey)
          ?? g.players.find((p) => !p.bot && p.name === guestName);
        if (player) {
          player.key = guestKey; // رجع بمفتاح جديد؟ مكانه هو هو
          if (player.disconnected) {
            player.disconnected = false;
            log(g, `${player.name} رجع اللعبة`);
            if (h.timer.grant === "disc" && g.turn === player.id) h.timer.grant = null;
          }
          h.game = g;
        }
      }
      // رد فوري بـ snapshot على أي hello، حتى لو العضو كان موجود
      h.link?.sendHost(makeSnapshot(h));
      broadcast();
      return;
    }
    if (msg.type === "action") {
      h.presence.seen(wire.from);
      hostDispatch(h, wire.from, msg.action);
    }
  }

  function createRoomServer(restore?: Session) {
    if (!SERVER_CONFIGURED) { setError(SERVER_NOT_READY_MSG); return; }
    const displayName = (restore?.name ?? name).trim();
    if (!displayName) { setError("اكتب اسمك الأول"); return; }
    storeSet("qadat-name", displayName);
    setError(""); setJoinFailed(null); setCreateFailed(false); setConnecting(true);
    const code = restore ? restore.code : makeRoomCode();
    const save = restore?.host ? reviveHostSave(restore.host, myKey) : null;
    const room = save?.room ?? createRoom(code, { key: myKey, name: displayName });
    const h: HostCtx = {
      link: null, presence: new Presence(), room, game: save?.game ?? null,
      timer: save?.timer ?? { endsAt: 0, grant: null, grantEndsAt: 0 },
      offer: save?.offer ?? null, chat: save?.chat ?? [],
      diceSeq: save?.diceSeq ?? 0, focusTile: save?.focusTile ?? 9,
      busy: false, grantUsed: save?.grantUsed ?? false,
      pendingDouble: save?.pendingDouble ?? false, negativeSeq: 0,
      botTimer: null, tick: null, presenceTick: null,
    };
    hostRef.current = h;
    let openedOnce = false;
    // السيرفر مش بيرد: مهلة واضحة وخطأ وزرار إعادة، مش تعليق للأبد
    const createDeadline = setTimeout(() => {
      if (openedOnce || hostRef.current !== h) return;
      h.link?.close(); hostRef.current = null;
      setConnecting(false); setCreateFailed(true);
      setError("معرفناش نوصل للسيرفر، اتأكد إن النت شغال عندك وجرّب تعمل الأوضة تاني");
    }, JOIN_TIMEOUT_MS);
    h.link = new ServerLink({
      role: "host", code, key: myKey, name: displayName,
      onMessage: (raw) => { if (hostRef.current === h) hostOnGuest(h, raw); },
      onPresence: (guestKey, connected) => {
        if (hostRef.current !== h || guestKey === myKey) return;
        if (connected) {
          // رجع: نفس منطق الـ ping (يرجع مكانه ويبان إنه رجع)
          hostOnGuest(h, JSON.stringify({ from: guestKey, msg: { type: "ping", key: guestKey } }));
        } else {
          h.presence.forget(guestKey);
          const member = h.room.members.find((m) => m.key === guestKey);
          if (member?.connected) markGuestGone(h, guestKey);
        }
      },
      onJoinError: (reason) => {
        if (hostRef.current !== h || openedOnce) return;
        clearTimeout(createDeadline);
        h.link?.close(); hostRef.current = null;
        setConnecting(false); setCreateFailed(true); setError(reason);
      },
      onConnect: () => {
        if (hostRef.current !== h) return;
        if (!openedOnce) {
          openedOnce = true;
          clearTimeout(createDeadline);
          h.tick = setInterval(() => hostTick(h), 400);
          // الحضور: اللي غاب عن الـ ping مدة حقيقية بس يبان disconnected
          h.presenceTick = setInterval(() => {
            h.presence.staleKeys().forEach((k) => {
              if (k !== myKey) markGuestGone(h, k);
            });
          }, 1000);
          setMode("host"); setConnecting(false); setHostGone(false);
          putRoomInUrl(code);
          persistHost(h, true);
          // كمّل اللعبة من مكان ما وقفت بعد الريفريش
          if (h.game && h.room.phase === "playing" && h.game.phase !== "over") {
            if (cur(h.game).cash < 0 && cur(h.game).bot) scheduleBotRecovery(h);
            else if (cur(h.game).skip > 0 && cur(h.game).cash >= 0) beginTurn(h);
            else if (cur(h.game).bot && h.game.phase === "roll" && cur(h.game).cash >= 0) scheduleBotRoll(h);
            else if (cur(h.game).bot && h.game.phase === "end") {
              const turnId = h.game.turn;
              setTimeout(() => {
                if (h.game && h.game.phase === "end" && h.game.turn === turnId
                  && cur(h.game).cash >= 0) endTurn(h);
              }, 800);
            }
          }
        }
        broadcast(); // الضيوف اللي مستنيين ياخدوا الحالة على طول
      },
    });
  }

  // ---------- الضيف ----------
  function guestPublish(ctx: GuestCtx, msg: ClientMessage | { type: "ping"; key: string }) {
    ctx.link?.sendGuest(msg);
  }
  function guestHello(ctx: GuestCtx) {
    guestPublish(ctx, { type: "hello", key: myKey, name: ctx.name });
  }

  function joinRoomServer(codeRaw: string, nameOverride?: string, restored = false) {
    if (!SERVER_CONFIGURED) { setError(SERVER_NOT_READY_MSG); return; }
    const displayName = (nameOverride ?? name).trim();
    const code = normalizeCode(codeRaw);
    if (!displayName) { setError("اكتب اسمك الأول"); return; }
    if (code.length < 4) { setError("اكتب كود الأوضة صح"); return; }
    if (guestRef.current) teardownGuest(guestRef.current);
    storeSet("qadat-name", displayName);
    setName(displayName);
    setError(""); setJoinFailed(null); setConnecting(true); setHostGone(false);
    const ctx: GuestCtx = {
      link: null, code, name: displayName, leaving: false,
      joinedOnce: false, restored, startedAt: Date.now(), lastSnapAt: 0,
      helloTimer: null, pingTimer: null, tick: null,
    };
    guestRef.current = ctx;
    ctx.tick = setInterval(() => {
      if (ctx.leaving || guestRef.current !== ctx) return;
      if (!ctx.joinedOnce && joinTimedOut(ctx.startedAt, Date.now())) { failJoin(ctx); return; }
      // الهوست اختفى (ريفريش مثلًا): بان كده وكمل hello لحد ما يرجع
      if (ctx.joinedOnce && Date.now() - ctx.lastSnapAt > 12000) {
        setHostGone(true);
        guestHello(ctx);
      }
    }, 1000);
    ctx.link = new ServerLink({
      role: "guest", code, key: myKey, name: displayName,
      onMessage: (raw) => {
        if (ctx.leaving || guestRef.current !== ctx) return;
        const wire = decodeHostWire(raw);
        if (!wire) return;
        const msg = wire.msg;
        if (msg.type === "reject") {
          if (wire.to && wire.to !== myKey) return; // الرفض ده لضيف تاني
          setError(msg.reason); setConnecting(false); setSnap(null); setMode("home");
          setJoinFailed(null);
          storeRemove(SESSION_KEY); savedGuestRef.current = "";
          teardownGuest(ctx);
          return;
        }
        if (!ctx.joinedOnce) { ctx.joinedOnce = true; putRoomInUrl(ctx.code); }
        ctx.lastSnapAt = Date.now();
        if (ctx.helloTimer) { clearInterval(ctx.helloTimer); ctx.helloTimer = null; }
        persistGuest(ctx.code, ctx.name);
        setSnap(msg); setMode("guest"); setConnecting(false); setHostGone(false);
      },
      onConnect: () => {
        if (ctx.leaving || guestRef.current !== ctx) return;
        guestHello(ctx);
        if (ctx.helloTimer) clearInterval(ctx.helloTimer);
        ctx.helloTimer = setInterval(() => guestHello(ctx), HELLO_RETRY_MS);
        if (ctx.pingTimer) clearInterval(ctx.pingTimer);
        ctx.pingTimer = setInterval(
          () => guestPublish(ctx, { type: "ping", key: myKey }), PING_MS);
      },
      onDown: () => { if (ctx.joinedOnce && !ctx.leaving) setHostGone(true); },
      onHostPresence: (connected) => {
        if (ctx.leaving || guestRef.current !== ctx) return;
        if (!connected && ctx.joinedOnce) setHostGone(true);
        if (connected) guestHello(ctx); // الهوست رجع: اطلب الحالة على طول
      },
      onJoinError: (reason) => {
        if (ctx.leaving || guestRef.current !== ctx) return;
        teardownGuest(ctx);
        setConnecting(false); setError(reason);
        setJoinFailed({ code: ctx.code, name: ctx.name });
      },
    });
  }

  function teardownGuest(ctx: GuestCtx) {
    ctx.leaving = true;
    if (ctx.helloTimer) clearInterval(ctx.helloTimer);
    if (ctx.pingTimer) clearInterval(ctx.pingTimer);
    if (ctx.tick) clearInterval(ctx.tick);
    ctx.link?.close();
    if (guestRef.current === ctx) guestRef.current = null;
  }

  function failJoin(ctx: GuestCtx) {
    teardownGuest(ctx);
    setConnecting(false);
    // جلسة مستعادة علقت: امسحها عشان الريفريش الجاي ميعلّقش على نفس الشاشة
    if (ctx.restored) { storeRemove(SESSION_KEY); savedGuestRef.current = ""; }
    setError("معرفناش ندخّلك الأوضة، اتأكد إن الأدمن فاتح اللعبة والنت شغال عندك، وجرّب تاني");
    setJoinFailed({ code: ctx.code, name: ctx.name });
  }

  // إلغاء محاولة دخول/إنشاء معلقة والرجوع للهوم من غير ما الجلسة تسد الشاشة
  function cancelConnecting() {
    if (guestRef.current) teardownGuest(guestRef.current);
    if (hostRef.current && !snap) {
      hostRef.current.link?.close();
      hostRef.current = null;
    }
    storeRemove(SESSION_KEY);
    savedGuestRef.current = "";
    setConnecting(false); setError(""); setJoinFailed(null); setCreateFailed(false);
    history.replaceState(null, "", location.pathname);
  }

  function dispatch(action: ClientAction) {
    if (mode === "host" && hostRef.current) hostDispatch(hostRef.current, myKey, action);
    else if (mode === "guest" && guestRef.current) {
      guestPublish(guestRef.current, { type: "action", action });
    }
  }

  function leaveRoom() {
    if (hostRef.current) {
      if (hostRef.current.tick) clearInterval(hostRef.current.tick);
      if (hostRef.current.presenceTick) clearInterval(hostRef.current.presenceTick);
      hostRef.current.link?.close();
      hostRef.current = null;
    }
    if (guestRef.current) teardownGuest(guestRef.current);
    // الخروج اليدوي بس هو اللي يمسح الجلسة
    storeRemove(SESSION_KEY);
    savedGuestRef.current = "";
    setSnap(null); setMode("home"); setHostGone(false); setError(""); setJoinFailed(null); setCreateFailed(false);
    history.replaceState(null, "", location.pathname);
  }

  const inviteLink = snap
    ? `${location.origin}${location.pathname}?room=${snap.room.code}` : "";
  function copyInvite() {
    navigator.clipboard?.writeText(inviteLink).then(() => {
      setCopied(true); setTimeout(() => setCopied(false), 1800);
    }).catch(() => { /* ignore */ });
  }

  // ---------- الشاشات ----------
  if (!snap) {
    return (
      <div className="page" ref={screenRef}>
        <header className="top">
          <div><h1>{GAME_NAME}</h1><div className="sub">{GAME_TAGLINE}</div></div>
        </header>
        <main className="lobby">
          <section className="panel">
            <h2>{inviteCode ? "صاحبك عازمك على قعدة" : "العب مع صحابك أونلاين"}</h2>
            <label className="field">اسمك
              <input value={name} placeholder="اكتب اسمك" maxLength={20}
                onChange={(e) => setName(e.target.value)} />
            </label>
            {inviteCode ? (
              <>
                <button className="bigBtn" disabled={connecting} onClick={() => joinRoomServer(inviteCode)}>
                  {connecting ? "بندخلك الأوضة..." : "ادخل الأوضة على طول"}
                </button>
                <p className="note">ده لينك دعوة، هتخش الأوضة على طول من غير كود.</p>
              </>
            ) : (<>
            <div className="choiceRow">
              <button className={`choiceBtn ${choice === "create" ? "sel" : ""}`}
                onClick={() => setChoice("create")}>اعمل أوضة</button>
              <button className={`choiceBtn ${choice === "join" ? "sel" : ""}`}
                onClick={() => setChoice("join")}>ادخل بكود</button>
            </div>
            {choice === "create" ? (
              <>
                <button className="bigBtn" disabled={connecting} onClick={() => createRoomServer()}>
                  {connecting ? "بنعمل الأوضة..." : "اعمل الأوضة"}
                </button>
                <p className="note">هتاخد كود تبعته لصحابك، واللي يخش براحته لحد 4 لعيبة. انت اللي بتبدأ اللعبة وقت ما الكل يبقى جاهز، وساعتها تختار عايز بوتس ولا لأ.</p>
              </>
            ) : (
              <>
                <label className="field">كود الأوضة
                  <input value={joinCode} placeholder="ABC123" maxLength={6} dir="ltr"
                    style={{ textAlign: "center", letterSpacing: 4, fontWeight: 800 }}
                    onChange={(e) => setJoinCode(normalizeCode(e.target.value))} />
                </label>
                <button className="bigBtn" disabled={connecting} onClick={() => joinRoomServer(joinCode)}>
                  {connecting ? "بندخل الأوضة..." : "ادخل الأوضة"}
                </button>
              </>
            )}
            </>)}
            {error && <p className="errorNote">{error}</p>}
            {joinFailed && !connecting && (<>
              <button className="bigBtn" onClick={() => joinRoomServer(joinFailed.code, joinFailed.name)}>
                جرّب تدخل تاني
              </button>
              <button className="ghostBtn" onClick={cancelConnecting}>ابدأ من الأول</button>
            </>)}
            {createFailed && !connecting && (
              <button className="bigBtn" onClick={() => createRoomServer()}>
                جرّب تعمل الأوضة تاني
              </button>
            )}
            {connecting && (<>
              <p className="note">{connectingSlow
                ? "الاتصال واخد وقت أطول من المعتاد، استنى معانا ثواني كمان..."
                : "بنوصّلك بالأوضة، استنى ثواني..."}</p>
              <button className="ghostBtn" onClick={cancelConnecting}>إلغاء</button>
            </>)}
          </section>
        </main>
      </div>
    );
  }

  const { room, timer, offer } = snap;
  const isAdmin = room.members.find((m) => m.key === myKey)?.admin ?? false;

  if (room.phase === "waiting") {
    const connected = connectedHumans(room);
    const botsMax = maxBots(room);
    const botCount = Math.min(room.botCount, botsMax);
    const totalPlayers = connected.length + botCount;
    return (
      <div className="page" ref={screenRef}>
        <header className="top">
          <div><h1>{GAME_NAME}</h1><div className="sub">اللي يخش براحته لحد {MAX_PLAYERS} لعيبة{botCount > 0 ? ` · معانا ${botCount} بوت` : ""}</div></div>
          <button className="pill ghost" onClick={() => { const on = muted; setSoundOn(on); setMuted(!on); if (on) playSound("turn"); }}>{muted ? "الصوت مقفول" : "الصوت شغال"}</button>
          <button className="pill ghost" onClick={leaveRoom}>اخرج</button>
        </header>
        <main className="lobby">
          <section className="panel waiting">
            <div className="sub">كود الأوضة، ابعته لصحابك</div>
            <div className="roomCode" dir="ltr">{room.code}</div>
            <button className="pill" onClick={copyInvite}>{copied ? "اتنسخ" : "انسخ لينك الدعوة"}</button>
            <div className="waitList">
              {room.members.map((m, mi) => (
                <div key={m.key} className="waitRow">
                  <span className="avatar sm" style={{ background: PLAYER_COLORS[mi % PLAYER_COLORS.length] }}><i /><i /></span>
                  <b>{m.name}{m.key === myKey ? " (انت)" : ""}</b>
                  {m.admin && <span className="chip">الأدمن</span>}
                  {!m.connected && <span className="disc">disconnected · غير متصل</span>}
                </div>
              ))}
              {Array.from({ length: botCount }, (_, i) => (
                <div key={`bot-${i}`} className="waitRow">
                  <span className="avatar sm" style={{ background: PLAYER_COLORS[(room.members.length + i) % PLAYER_COLORS.length] }}><i /><i /></span>
                  <b>بوت</b>
                  <span className="chip">بوت</span>
                </div>
              ))}
              {room.members.length < MAX_PLAYERS && (
                <div className="waitRow empty">مستنيين صحابك يدخلوا بالكود...</div>
              )}
            </div>
            {hostGone && <p className="errorNote">الاتصال بالأدمن اتقطع، بنحاول نرجع...</p>}
            {isAdmin ? (
              <>
                <div className="field">عايز بوتس تلعب معاكم؟
                  <div className="segRow">
                    <button className={`segBtn ${botCount === 0 ? "sel" : ""}`}
                      onClick={() => dispatch({ kind: "setBots", botCount: 0 })}>لأ، من غير بوتس</button>
                    <button className={`segBtn ${botCount > 0 ? "sel" : ""}`} disabled={botsMax === 0}
                      onClick={() => dispatch({ kind: "setBots", botCount: Math.max(1, botCount) })}>أيوه</button>
                  </div>
                </div>
                {botCount > 0 && (
                  <div className="field">كام بوت؟
                    <div className="segRow">
                      {Array.from({ length: botsMax }, (_, i) => i + 1).map((n) => (
                        <button key={n} className={`segBtn ${botCount === n ? "sel" : ""}`}
                          onClick={() => dispatch({ kind: "setBots", botCount: n })}>{n}</button>
                      ))}
                    </div>
                  </div>
                )}
                <button className="bigBtn" disabled={!canStart(room, myKey, botCount)}
                  onClick={() => dispatch({ kind: "start", botCount })}>
                  ابدأ اللعبة ({totalPlayers} لعيبة)
                </button>
                {totalPlayers < 2 &&
                  <p className="note">لسه محتاج لاعب كمان: استنى صاحبك يدخل بالكود، أو اختار بوت من فوق.</p>}
              </>
            ) : (
              <p className="waitingNote">مستنيين الأدمن يبدأ اللعبة...</p>
            )}
          </section>
        </main>
        <ChatDock chat={chatMsgs} myKey={myKey} open={chatOpen} unread={chatUnread}
          onToggle={() => setChatOpen((o) => !o)}
          onSend={(text) => dispatch({ kind: "chat", text })} />
      </div>
    );
  }

  if (!game || !me) return null;
  const current = cur(game);
  const tile = TILES[selected];
  const prop = game.props[selected];
  const ownerProps = prop.owner >= 0 ? ownedBy(game, prop.owner) : [];
  const buildC = tile.set ? SETS[tile.set].buildCost : 0;
  const myProp = myTurn && prop.owner === me.id;
  const fullSets = new Set<string>();
  for (const setId of Object.keys(SETS) as (keyof typeof SETS)[]) {
    const idxs = TILES.map((t, i) => (t.set === setId ? i : -1)).filter((i) => i >= 0);
    const o = game.props[idxs[0]].owner;
    if (o >= 0 && idxs.every((i) => game.props[i].owner === o)) fullSets.add(`${o}:${setId}`);
  }
  const myNegative = me.alive && me.cash < 0;

  return (
    <div className="page gamePage" ref={screenRef}>
      <header className="top">
        <div><h1>{GAME_NAME}</h1>
          <div className="sub">أوضة <span dir="ltr">{room.code}</span> · البداية ${STARTING_CASH.toLocaleString()}</div></div>
        <div className="topBtns">
          {game.phase !== "over" && <button className="pill dealPill" onClick={() => setTradeOpen(true)}>ديل</button>}
          <button className="pill" onClick={copyInvite}>{copied ? "اتنسخ" : "انسخ لينك الدعوة"}</button>
          <button className="pill ghost" onClick={leaveRoom}>اخرج</button>
        </div>
      </header>
      {hostGone && <p className="errorNote center">الاتصال بالأدمن اتقطع، بنحاول نرجعك مكانك...</p>}
      <main className="game">
        <section className="boardWrap">
          <div className="board">
            {CELL_TILE.map((idx, cell) => {
              if (idx < 0) return <div key={cell} style={{ visibility: "hidden" }} />;
              const t = TILES[idx], pr = game.props[idx];
              return (
                <button key={cell} id={`tile-${idx}`} className={`tile ${selected === idx && sheetOpen ? "sel" : ""} ${pr.owner >= 0 ? "owned" : ""}`}
                  style={{
                    ...(t.set ? {
                      backgroundImage: pr.owner >= 0
                        ? `linear-gradient(0deg, ${game.players[pr.owner].color}E6, ${game.players[pr.owner].color}73 55%, rgba(10,33,38,.45)), url(${flagImg(t.set)})`
                        : `linear-gradient(180deg, rgba(10,33,38,.38), rgba(10,33,38,.66)), url(${flagImg(t.set)})`,
                      backgroundSize: "cover", backgroundPosition: "center",
                    } : pr.owner >= 0 ? {
                      background: `linear-gradient(0deg, ${game.players[pr.owner].color}E6, ${game.players[pr.owner].color}73)`,
                    } : {}),
                    ...(pr.owner >= 0 ? {
                      borderColor: game.players[pr.owner].color,
                      boxShadow: `inset 0 0 0 1px ${game.players[pr.owner].color}`,
                    } : {}),
                  }}
                  onClick={() => { setSelected(idx); setSheetOpen(true); }}>
                  {!t.set && <Icon kind={t.kind} />}
                  <span className="tname">{t.name.replace("سان فرانسيسكو", "سان فران.")}</span>
                  {t.price && <span className="tprice">${t.price}</span>}
                  {pr.houses > 0 && <Buildings level={pr.houses} />}
                                  </button>
              );
            })}
          </div>
          {game.players.map((p, k) => {
            const [c, r] = tileRC(p.pos);
            const off = [[-13, -13], [13, -13], [-13, 13], [13, 13]][k % 4];
            return p.alive && (
              <div key={p.id} id={`token-${p.id}`} className="token"
                style={{
                  background: p.color, opacity: p.disconnected ? 0.45 : 1,
                  left: `calc(${(c + 0.5) / 11 * 100}% + ${off[0]}px)`,
                  top: `calc(${(r + 0.5) / 11 * 100}% + ${off[1]}px)`,
                }}><i /><i /></div>
            );
          })}
          <div className="centre">
            <h2>{GAME_NAME}</h2>
            <p>{GAME_TAGLINE}</p>
            <DicePair dice={game.lastDice} seq={snap.diceSeq} />
            <div className="turnLabel">
              {game.phase === "over" ? `الفايز هو ${game.players[game.winner]?.name}`
                : myTurn ? "دورك" : `دور ${current.name}`}
            </div>
            {myTurn && game.phase === "roll" && me.cash >= 0 && (
              <div className="centreBtns">
                <button className="rollBtn centreBtn" onClick={() => dispatch({ kind: "roll" })}>ارمي النرد</button>
                {me.prison > 0 && me.cash >= 50 && (
                  <button className="ghostBtn centreBtn prisonBtn" onClick={() => dispatch({ kind: "payPrison" })}>ادفع $50 واطلع من السجن</button>
                )}
                <button className="ghostBtn centreBtn dealCentreBtn" onClick={() => setTradeOpen(true)}>اعمل ديل</button>
              </div>
            )}
            {myTurn && myNegative && (
              <div className="centreBtns">
                <button className="ghostBtn centreBtn dealCentreBtn" onClick={() => setTradeOpen(true)}>اعمل ديل</button>
                <button className="dangerBtn centreBtn" onClick={() => dispatch({ kind: "surrender" })}>انسحب واطلع</button>
              </div>
            )}
            {!myTurn && game.phase !== "over" && (
              <button className="ghostBtn centreBtn dealCentreBtn" onClick={() => setTradeOpen(true)}>اعمل ديل</button>
            )}
            {myTurn && game.phase === "buy" && (
              <div className="centreBtns">
                <button className="rollBtn centreBtn" onClick={() => dispatch({ kind: "buy" })}>
                  اشتري {TILES[me.pos].name} بـ ${TILES[me.pos].price}
                </button>
                <button className="ghostBtn centreBtn" onClick={() => dispatch({ kind: "decline" })}>عدّي</button>
              </div>
            )}
            {myTurn && game.phase === "end" && me.cash >= 0 && (
              <button className="rollBtn centreBtn" onClick={() => { dispatch({ kind: "endTurn" }); setSheetOpen(false); }}>انهي اللعب</button>
            )}
            {game.phase !== "over" && current.cash >= 0 && <TimerBar endsAt={timer.endsAt} />}
            <div className="log">{game.log.slice(0, 2).map((l, i) => <div key={`${l}-${i}`}>{l}</div>)}</div>
          </div>
        </section>

        <aside>
          <div className="colorKey" aria-label="ألوان اللاعبين">
            {game.players.map((p) => (
              <span key={p.id} className="colorKeyItem" style={{ borderColor: p.color }}>
                <span className="bannerDot" style={{ background: p.color }} />{p.name.replace("بوت · ", "")}
              </span>
            ))}
          </div>
          <div className="players">
            {game.players.map((p) => (
              <PlayerCard key={p.id} p={p} active={p.id === game.turn && p.alive}
                propsCount={ownedBy(game, p.id).length} isMe={p.id === me.id} />
            ))}
          </div>

          <div className="panel myProps">
            <h3>بلادي ({ownedBy(game, me.id).length})</h3>
            {ownedBy(game, me.id).length === 0
              ? <p className="note">لسه مشتريتش حاجة.</p>
              : <div className="chips">
                  {ownedBy(game, me.id).map(({ t, i }) => (
                    <button key={i} className="chip btn" style={{ borderColor: me.color }}
                      onClick={() => { setSelected(i); setSheetOpen(true); }}>
                      {t.name} <b>${t.price}</b>
                    </button>
                  ))}
                </div>}
            <p className="note">دوس على أي بلد عشان تطوّرها أو تبيعها للبنك بنص سعرها في دورك.</p>
          </div>
          <p className="note">دوس على أي بلد هيطلعلك كارتها الصغير تحت: سعرها وإيجارها وتكلفة تطويرها والإيجار بعد التطوير.</p>
        </aside>
      </main>

      {banner && (
        <div key={banner.key} className={`buyBanner ${banner.big ? "big" : ""}`} style={{ borderColor: banner.color }}>
          {banner.flagSet
            ? <span className="flag big" style={{ background: flagBg(banner.flagSet) }} />
            : <span className="bannerDot" style={{ background: banner.color }} />}
          {banner.text}
        </div>
      )}

      {sheetOpen && (
        <TileSheet key={selected} tile={tile} prop={prop} ownerProps={ownerProps}
          ownerName={prop.owner >= 0 ? game.players[prop.owner].name : ""}
          ownerColor={prop.owner >= 0 ? game.players[prop.owner].color : ""}
          rentNow={tile.kind === "city" && prop.owner >= 0
            ? rentOf(game, selected, game.lastDice[0] + game.lastDice[1]) : (tile.rent ?? 0)}
          rentNext={nextRentOf(game, selected)} buildC={buildC}
          showBuy={game.phase === "buy" && myTurn && selected === me.pos}
          onBuy={() => { dispatch({ kind: "buy" }); setSheetOpen(false); }}
          onDecline={() => { dispatch({ kind: "decline" }); setSheetOpen(false); }}
          myProp={prop.owner === me.id && (myNegative || (myTurn && (game.phase === "roll" || game.phase === "end")))}
          sellVal={sellValue(game, selected)}
          onSellProperty={() => { dispatch({ kind: "sellProperty", tile: selected }); setSheetOpen(false); }}
          canBuildHere={myProp && canBuild(game, me.id, selected)}
          onBuild={() => dispatch({ kind: "build", tile: selected })}
          onSell={() => dispatch({ kind: "sellHouse", tile: selected })}
          missing={tile.set
            ? TILES.filter((t, i) => t.set === tile.set && game.props[i].owner !== me.id).map((t) => t.name)
            : []}
          setLabel={tile.set ? SETS[tile.set].label : ""}
          onClose={() => setSheetOpen(false)} />
      )}

      {game.phase !== "over" && (
        <div className="actionBar">
          {myTurn && game.phase === "roll" && me.cash >= 0 && <>
            <button className="rollBtn" onClick={() => dispatch({ kind: "roll" })}>ارمي النرد</button>
            {me.prison > 0 && me.cash >= 50 && (
              <button className="ghostBtn prisonBtn" onClick={() => dispatch({ kind: "payPrison" })}>ادفع $50 واطلع</button>
            )}
          </>}
          {myTurn && game.phase === "buy" && <>
            <button className="rollBtn" onClick={() => { dispatch({ kind: "buy" }); setSheetOpen(false); }}>
              اشتري {TILES[me.pos].name} بـ ${TILES[me.pos].price}</button>
            <button className="ghostBtn" onClick={() => { dispatch({ kind: "decline" }); setSheetOpen(false); }}>عدّي</button>
          </>}
          {myTurn && game.phase === "end" && me.cash >= 0 && <>
            <button className="rollBtn" onClick={() => { dispatch({ kind: "endTurn" }); setSheetOpen(false); }}>انهي اللعب</button>
          </>}
          {myTurn && myNegative && <>
            <span className="actionHint">رصيدك بالسالب (${me.cash})، بيع بلد أو نزّل بيت أو اعمل ديل عشان ترجع موجب وتلعب</span>
            <button className="dangerBtn" onClick={() => dispatch({ kind: "surrender" })}>انسحب واطلع</button>
          </>}
          {!myTurn && <>
            <span className="actionHint"><span className="bannerDot" style={{ background: current.color }} /> دور {current.name}
              {current.cash < 0 ? "، رصيده بالسالب ومستني يرجع موجب" : current.bot ? "" : "، مستنيينه يلعب"}</span>
            {myNegative && (
              <button className="dangerBtn" onClick={() => dispatch({ kind: "surrender" })}>انسحب واطلع</button>
            )}
            {timer.grant && current.id !== me.id && (
              <button className="grantBtn" onClick={() => dispatch({ kind: "grant" })}>
                {timer.grant === "disc" ? "اديله دقيقة زيادة عشان يرجع" : "اديله دقيقتين زيادة"}
              </button>
            )}
          </>}
          <button className="ghostBtn dealBtn" onClick={() => setTradeOpen(true)}>ديل</button>
        </div>
      )}

      {tradeOpen && game.phase !== "over" && (
        <TradeModal game={game} from={me.id} onClose={() => setTradeOpen(false)}
          onSend={(o) => { setTradeOpen(false); dispatch({ kind: "tradeOffer", offer: o }); }} />
      )}
      {offer && offer.to === me.id && (
        <Modal>
          <h3>عرض ديل من {game.players[offer.from].name}</h3>
          <p>هيديك ${offer.giveCash} و{offer.giveProps.map((i) => TILES[i].name).join("، ") || "من غير بلاد"}،
            وياخد ${offer.getCash} و{offer.getProps.map((i) => TILES[i].name).join("، ") || "من غير بلاد"}.</p>
          <div className="cardBtns">
            <button className="buyBtn" onClick={() => dispatch({ kind: "tradeRespond", accept: true })}>اقبل</button>
            <button className="skipBtn" onClick={() => dispatch({ kind: "tradeRespond", accept: false })}>ارفض</button>
          </div>
        </Modal>
      )}
      {offer && offer.from === me.id && (
        <div className="toast">بعت عرض الديل، مستنيين {game.players[offer.to].name} يرد...</div>
      )}

      <ChatDock chat={chatMsgs} myKey={myKey} open={chatOpen} unread={chatUnread} inGame
        onToggle={() => setChatOpen((o) => !o)}
        onSend={(text) => dispatch({ kind: "chat", text })} />

      {game.phase === "over" && (
        <Modal winner>
          <div className="sub">{GAME_NAME}</div>
          <h2>الفايز هو <span>{game.players[game.winner]?.name}</span></h2>
          <p>آخر واحد واقف هو اللي كسب</p>
          <button className="bigBtn" onClick={() => dispatch({ kind: "playAgain" })}>العب تاني</button>
          <p className="note">هنرجع كلنا لشاشة انتظار نفس الأوضة بنفس الكود.</p>
        </Modal>
      )}
    </div>
  );
}


// شات كتابة حرة بين الصحاب: زرار ثابت بيفتح ويقفل، وعدّاد للرسايل
// الجديدة وانت قافله. مكانه ركن تحت، فوق شريط الأكشن في اللعبة،
// فمبيزحمش البورد ولا أزرار اللعب، والكيبورد على الموبايل بيحرّكه لفوق.
function ChatDock(props: {
  chat: ChatMessage[]; myKey: string; open: boolean; unread: number;
  inGame?: boolean; onToggle: () => void; onSend: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const logRef = useRef<HTMLDivElement>(null);
  const { chat, open } = props;
  useEffect(() => {
    const el = logRef.current;
    if (open && el) el.scrollTop = el.scrollHeight;
  }, [open, chat.length]);
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    props.onSend(text);
    setDraft("");
  };
  return (
    <div className={`chatDock ${props.inGame ? "inGame" : ""}`}>
      {open && (
        <section className="chatPanel" aria-label="شات الصحاب">
          <header className="chatHead">
            <b>شات الصحاب</b>
            <button className="sheetClose chatClose" onClick={props.onToggle} aria-label="اقفل الشات">×</button>
          </header>
          <div className="chatLog" ref={logRef}>
            {chat.length === 0
              ? <p className="note">لسه مفيش كلام، اكتب أول رسالة لصحابك.</p>
              : chat.map((m) => (
                <div key={m.id} className={`chatMsg ${m.key === props.myKey ? "mine" : ""}`}
                  style={{ borderColor: m.color }}>
                  <span className="chatWho" style={{ color: m.color }}>
                    {m.key === props.myKey ? "انت" : m.name}
                    {m.at > 0 && <time>{new Date(m.at).toLocaleTimeString("ar-EG",
                      { hour: "numeric", minute: "2-digit" })}</time>}
                  </span>
                  <span className="chatText">{m.text}</span>
                </div>
              ))}
          </div>
          <form className="chatForm" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <input value={draft} maxLength={CHAT_MAX_LEN} placeholder="اكتب لصحابك..."
              aria-label="رسالتك" enterKeyHint="send" autoComplete="off"
              onChange={(e) => setDraft(e.target.value)} />
            <button type="submit" className="chatSend" disabled={!draft.trim()}>ابعت</button>
          </form>
        </section>
      )}
      <button className="chatBtn" onClick={props.onToggle} aria-expanded={open}>
        الشات
        {props.unread > 0 && <span className="chatBadge">{props.unread}</span>}
      </button>
    </div>
  );
}

// كارت البلد الصغير: بيطلع تحت فوق شريط الأكشن لما تدوس على البلد
function TileSheet(props: {
  tile: typeof TILES[number]; prop: { owner: number; houses: number };
  ownerProps: { t: typeof TILES[number]; i: number }[]; ownerName: string; ownerColor: string;
  rentNow: number; rentNext: number; buildC: number; showBuy: boolean;
  onBuy: () => void; onDecline: () => void;
  myProp: boolean; canBuildHere: boolean; onBuild: () => void; onSell: () => void;
  sellVal: number; onSellProperty: () => void;
  missing: string[]; setLabel: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && !reducedMotion()) {
      gsap.fromTo(ref.current, { y: 46, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.32, ease: "back.out(1.5)" });
    }
  }, []);
  const { tile, prop } = props;
  const isCity = tile.kind === "city";
  const [confirmSell, setConfirmSell] = useState(false);
  return (
    <div className="tileSheet" ref={ref} role="dialog" aria-label={tile.name}>
      <button className="sheetClose" onClick={props.onClose} aria-label="اقفل">×</button>
      <div className="cardTitle">
        {tile.set && <span className="flag big" style={{ background: flagBg(tile.set) }} />}
        <h3>{tile.name}</h3>
        {tile.price && <span className="price">${tile.price}</span>}
      </div>
      {tile.price ? (
        <>
          <div className="sheetRows">
            {isCity && <span>الإيجار دلوقتي <b>${props.rentNow}</b></span>}
            {tile.kind === "airport" && <span>الإيجار <b>من $25 لحد $200</b></span>}
            {tile.kind === "utility" && <span>الإيجار <b>4 أضعاف النرد</b></span>}
            {isCity && prop.houses < 5 && <>
              <span>التطوير ({prop.houses === 4 ? "فندق" : "بيت"}) <b>${props.buildC}</b></span>
              <span>الإيجار بعد التطوير <b>${props.rentNext}</b></span>
            </>}
            {prop.houses > 0 && <span>{prop.houses === 5 ? "عليها فندق" : `عليها ${prop.houses} بيت`}</span>}
          </div>
          <div className="rentRow"><span>المالك</span>
            <b>{prop.owner >= 0
              ? <><span className="bannerDot" style={{ background: props.ownerColor }} /> {props.ownerName} · معاه {props.ownerProps.length} بلد</>
              : "لسه محدش"}</b></div>
          {props.ownerProps.length > 0 && <div className="chips">
            {props.ownerProps.map(({ t, i }) => <span key={i} className="chip">{t.name} <b>${t.price}</b></span>)}
          </div>}
        </>
      ) : <p className="note">خانة خاصة.</p>}
      {props.showBuy && (
        <div className="cardBtns">
          <button className="buyBtn" onClick={props.onBuy}>اشتري بـ ${tile.price}</button>
          <button className="skipBtn" onClick={props.onDecline}>عدّي</button>
        </div>
      )}
      {props.myProp && tile.price && (
        confirmSell ? (
          <div className="cardBtns wrap">
            <button className="dangerBtn" onClick={props.onSellProperty}>
              أيوه، بيع {tile.name} للبنك بـ ${props.sellVal}{prop.houses > 0 ? " (شامل البيوت)" : ""}</button>
            <button className="skipBtn" onClick={() => setConfirmSell(false)}>لأ، خليها</button>
          </div>
        ) : (
          <div className="cardBtns">
            <button className="skipBtn sellBtn" onClick={() => setConfirmSell(true)}>
              بيع للبنك بنص السعر (${props.sellVal})</button>
          </div>
        )
      )}
      {props.myProp && (props.canBuildHere || prop.houses > 0) && (
        <div className="cardBtns wrap">
          {props.canBuildHere &&
            <button className="buyBtn" onClick={props.onBuild}>
              طوّر: ابني {prop.houses === 4 ? "فندق" : "بيت"} بـ ${props.buildC} والإيجار يبقى ${props.rentNext}</button>}
          {prop.houses > 0 &&
            <button className="skipBtn" onClick={props.onSell}>بيع بيت</button>}
        </div>
      )}
      {props.myProp && isCity && prop.houses < 5 && props.missing.length > 0 && (
        <p className="sheetLock">ناقصك {props.missing.join(" و")} عشان تطوّر — كمل مجموعة {props.setLabel} الأول</p>
      )}
      {props.myProp && isCity && !props.canBuildHere && prop.houses < 5 && props.missing.length === 0 && (
        <p className="sheetLock">المجموعة كاملة، بس التطوير واقف دلوقتي (فلوس أو بناء متساوي)</p>
      )}
    </div>
  );
}

function TradeModal({ game, from, onClose, onSend }: {
  game: GameState; from: number; onClose: () => void;
  onSend: (o: Omit<TradeOffer, "from">) => void;
}) {
  const others = game.players.filter((p) => p.alive && p.id !== from);
  const [to, setTo] = useState(others[0]?.id ?? -1);
  const [giveCash, setGiveCash] = useState(0);
  const [getCash, setGetCash] = useState(0);
  const [giveProps, setGiveProps] = useState<number[]>([]);
  const [getProps, setGetProps] = useState<number[]>([]);
  const toggle = (list: number[], set: (v: number[]) => void, i: number) =>
    set(list.includes(i) ? list.filter((x) => x !== i) : [...list, i]);
  return (
    <Modal wide>
      <h3>اعمل ديل</h3>
      <label className="field">مع مين
        <select value={to} onChange={(e) => { setTo(+e.target.value); setGetProps([]); }}>
          {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div className="tradeCols">
        <div>
          <h4>هتدي</h4>
          <label className="field">فلوس<input type="number" min={0} max={Math.max(0, game.players[from].cash)} value={giveCash}
            onChange={(e) => setGiveCash(Math.min(Math.max(0, game.players[from].cash), Math.max(0, +e.target.value)))} /></label>
          {ownedBy(game, from).map(({ t, i }) => (
            <label key={i} className="check"><input type="checkbox" checked={giveProps.includes(i)}
              onChange={() => toggle(giveProps, setGiveProps, i)} /> {t.name} (${t.price})</label>
          ))}
        </div>
        <div>
          <h4>هتاخد</h4>
          <label className="field">فلوس<input type="number" min={0} max={Math.max(0, game.players[to]?.cash ?? 0)} value={getCash}
            onChange={(e) => setGetCash(Math.min(Math.max(0, game.players[to]?.cash ?? 0), Math.max(0, +e.target.value)))} /></label>
          {ownedBy(game, to).map(({ t, i }) => (
            <label key={i} className="check"><input type="checkbox" checked={getProps.includes(i)}
              onChange={() => toggle(getProps, setGetProps, i)} /> {t.name} (${t.price})</label>
          ))}
        </div>
      </div>
      <p className="note">تقدر تدي فلوس من غير مقابل (سلفة لصاحبك السالب)، أو تبيع بلدك مقابل فلوس ترجعك موجب.</p>
      <div className="cardBtns">
        <button className="buyBtn" onClick={() => onSend({ to, giveCash, getCash, giveProps, getProps })}>ابعت العرض</button>
        <button className="skipBtn" onClick={onClose}>إلغاء</button>
      </div>
    </Modal>
  );
}
