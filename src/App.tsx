import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { GAME_NAME, GAME_TAGLINE } from "./config";
import { TILES, SETS, tileRC } from "./game/board";
import {
  type GameState, type Settings, type TradeOffer, DEFAULT_SETTINGS, BOT_NAMES,
  createGame, clone, cur, ownedBy, rentOf, buildCost, canBuild, build, sellHouse,
  mortgage, unmortgage, mortgageValue, unmortgageCost, buy, resolveLanding,
  declineBuy, placeBid, closeAuction, executeTrade, bailOut, declareBankrupt,
  nextTurn, log,
} from "./game/engine";
import { botWantsBuy, botAuctionCap, botDevelop, botRaiseCash, botAcceptsTrade, botBailout } from "./game/bots";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const flagBg = (set: keyof typeof SETS) => {
  const s = SETS[set];
  const stops = s.flag.map((c, k) => `${c} ${k * 100 / s.flag.length}% ${(k + 1) * 100 / s.flag.length}%`).join(",");
  return `linear-gradient(${s.vertical ? "90deg" : "180deg"},${stops})`;
};
const PIPS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

function Die({ n, id }: { n: number; id: string }) {
  return <div className="die" id={id}>{Array.from({ length: 9 }, (_, k) =>
    <div key={k} className={`pip ${PIPS[n].includes(k) ? "on" : ""}`} />)}</div>;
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

export default function App() {
  const [screen, setScreen] = useState<"lobby" | "game">("lobby");
  const [settings, setSettings] = useState<Settings>({ ...DEFAULT_SETTINGS });
  const [humanNames, setHumanNames] = useState<string[]>(["يوسف", "صاحبي"]);
  const [roomCode, setRoomCode] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [gs, setGs] = useState<GameState | null>(null);
  const gsRef = useRef<GameState | null>(null);
  const [selected, setSelected] = useState(9);
  const [busy, setBusy] = useState(false);
  const [displayPos, setDisplayPos] = useState<number[]>([]);
  const [timer, setTimer] = useState(60);
  const [grant, setGrant] = useState<null | "time" | "disc">(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [offer, setOffer] = useState<TradeOffer | null>(null);
  const [chat, setChat] = useState<string[]>([]);
  const timerRef = useRef<number>(60);
  const grantUsedRef = useRef(false);
  const pendingDoubleRef = useRef(false);

  const commit = (s: GameState) => { gsRef.current = s; setGs(s); };
  const mutate = (fn: (s: GameState) => void) => {
    if (!gsRef.current) return;
    const s = clone(gsRef.current); fn(s); commit(s);
  };

  function startGame() {
    const humans = humanNames.map((n) => n.trim()).filter(Boolean).slice(0, settings.maxPlayers);
    if (humans.length < 1) return;
    const seats: { name: string; bot: boolean }[] = humans.map((name) => ({ name, bot: false }));
    if (settings.botsFill) {
      let bi = 0;
      while (seats.length < settings.maxPlayers) seats.push({ name: `بوت · ${BOT_NAMES[bi++ % BOT_NAMES.length]}`, bot: true });
    }
    if (seats.length < 2) seats.push({ name: `بوت · ${BOT_NAMES[0]}`, bot: true });
    const code = joinCode.trim().toUpperCase() || roomCode || Math.random().toString(36).slice(2, 7).toUpperCase();
    setRoomCode(code);
    const s = createGame(seats, settings);
    commit(s);
    setDisplayPos(s.players.map(() => 0));
    setSelected(9); setChat([]); setGrant(null);
    setScreen("game");
    timerRef.current = 60; setTimer(60); grantUsedRef.current = false;
  }

  const state = gs;
  const me = state ? cur(state) : null;
  const humanTurn = !!state && !!me && !me.bot && me.alive && state.phase !== "over";

  // مؤقت الدور
  useEffect(() => {
    if (screen !== "game" || !state || state.phase === "over") return;
    const iv = setInterval(() => {
      if (busy || grant) return;
      timerRef.current -= 1;
      setTimer(timerRef.current);
      if (timerRef.current <= 0) {
        if (!grantUsedRef.current) { setGrant("time"); timerRef.current = 10; }
        else endTurnFlow();
      }
    }, 1000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, busy, grant, state?.turn, state?.phase]);

  // دور البوت
  useEffect(() => {
    if (screen !== "game" || !state || busy) return;
    const p = cur(state);
    if (p.bot && p.alive && state.phase === "roll") {
      const t = setTimeout(() => { void doRoll(); }, 900);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, state?.turn, state?.phase, busy]);

  // مزاد: بوتس تزايد + إغلاق عند انتهاء الوقت
  useEffect(() => {
    if (!state?.auction) return;
    const iv = setInterval(() => {
      const s0 = gsRef.current; if (!s0?.auction) return;
      if (Date.now() >= s0.auction.endsAt) {
        const s = clone(s0); closeAuction(s); commit(s);
        void afterAction();
        return;
      }
      const a = s0.auction;
      const bots = s0.players.filter((p) => p.bot && p.alive && p.id !== a.leader);
      for (const b of bots) {
        const cap = botAuctionCap(s0, b.id, a.tile);
        if (a.bid + 10 <= cap && Math.random() < 0.55) {
          mutate((s) => { placeBid(s, b.id, Math.min(cap, a.bid + (Math.random() < 0.3 ? 50 : 10))); });
          break;
        }
      }
    }, 1100);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!state?.auction]);

  async function animateMove(pid: number, from: number, steps: number) {
    for (let k = 1; k <= steps; k++) {
      const pos = (from + k) % 40;
      setDisplayPos((d) => { const n = [...d]; n[pid] = pos; return n; });
      const el = document.getElementById(`token-${pid}`);
      if (el) gsap.fromTo(el, { y: 0 }, { y: -14, duration: 0.13, yoyo: true, repeat: 1, ease: "power2.out" });
      await sleep(250);
    }
  }

  async function doRoll() {
    const s0 = gsRef.current; if (!s0 || busy) return;
    setBusy(true); setGrant(null);
    const s = clone(s0);
    const p = cur(s);
    if (p.skip > 0) {
      p.skip--; log(s, `${p.name} هيضيع الدور ده (إجازة)`);
      commit(s); await sleep(700); setBusy(false); endTurnFlow(); return;
    }
    const d1 = 1 + Math.floor(Math.random() * 6), d2 = 1 + Math.floor(Math.random() * 6);
    s.lastDice = [d1, d2];
    commit(s);
    gsap.fromTo("#die1,#die2", { rotation: 0, y: 0 }, { rotation: 16, y: -12, duration: 0.16, yoyo: true, repeat: 3, ease: "power1.inOut" });
    await sleep(620);
    const s2 = clone(gsRef.current!);
    const pl = cur(s2);
    log(s2, `${pl.name} رمى ${d1}+${d2}=${d1 + d2}${d1 === d2 ? " (دبل)" : ""}`);
    if (pl.prison > 0) {
      if (d1 === d2) { pl.prison = 0; log(s2, `${pl.name} جاب دبل وطلع من السجن`); }
      else {
        pl.prison--; log(s2, `${pl.name} لسه في السجن`);
        commit(s2); await sleep(650); setBusy(false); endTurnFlow(); return;
      }
    }
    if (d1 === d2) {
      s2.doubles++;
      if (s2.doubles >= 3) {
        pl.pos = 10; pl.prison = 2; s2.doubles = 0;
        log(s2, `${pl.name} جاب 3 دبل ورا بعض، راح السجن`);
        commit(s2); syncDisplay(s2); await sleep(650); setBusy(false); endTurnFlow(); return;
      }
    } else s2.doubles = 0;
    pendingDoubleRef.current = d1 === d2;
    const from = pl.pos;
    commit(s2);
    await animateMove(pl.id, from, d1 + d2);
    const s3 = clone(gsRef.current!);
    const pp = cur(s3);
    const raw = from + d1 + d2;
    pp.pos = raw % 40;
    if (raw >= 40 && pp.pos !== 0) { pp.cash += 200; log(s3, `${pp.name} عدّى البداية +$200`); }
    if (pp.pos === 0) { pp.cash += 300; log(s3, `${pp.name} وقف على البداية +$300`); }
    setSelected(pp.pos);
    const res = resolveLanding(s3, pp.id, d1 + d2);
    syncDisplay(s3);
    if (res === "buyPrompt") {
      s3.phase = "buy";
      commit(s3); setBusy(false);
      if (pp.bot) {
        await sleep(750);
        const s4 = clone(gsRef.current!);
        if (botWantsBuy(s4, pp.id, pp.pos)) buy(s4, pp.id, pp.pos);
        else declineBuy(s4, pp.id);
        commit(s4);
        if (!gsRef.current!.auction) await afterAction();
      }
      return;
    }
    commit(s3); setBusy(false);
    if (res !== "debt") await afterAction();
  }

  function syncDisplay(s: GameState) { setDisplayPos(s.players.map((p) => p.pos)); }

  async function afterAction() {
    const s = gsRef.current; if (!s || s.phase === "over" || s.phase === "debt") return;
    const p = cur(s);
    if (p.bot) mutate((x) => botDevelop(x, p.id));
    if (pendingDoubleRef.current && p.alive) {
      pendingDoubleRef.current = false;
      mutate((x) => log(x, `${p.name} هيرمي تاني عشان جاب دبل`));
      await sleep(500);
      if (p.bot) void doRoll();
      return;
    }
    endTurnFlow();
  }

  function endTurnFlow() {
    setGrant(null); grantUsedRef.current = false;
    timerRef.current = 60; setTimer(60);
    mutate((s) => nextTurn(s));
  }

  function humanBuy() {
    mutate((s) => { buy(s, s.turn, cur(s).pos); s.phase = "roll"; });
    void afterAction();
  }
  function humanDecline() {
    let auction = false;
    mutate((s) => { auction = declineBuy(s, s.turn) === "auction"; if (!auction) s.phase = "roll"; });
    if (!auction) void afterAction();
  }
  function grantTime() {
    if (grant === "disc") { timerRef.current += 60; mutate((s) => log(s, "اديناله دقيقة زيادة عشان يرجع")); }
    else { timerRef.current += 120; grantUsedRef.current = true; mutate((s) => log(s, "حد اداله دقيقتين زيادة")); }
    setTimer(timerRef.current); setGrant(null);
  }
  function toggleDisc(pid: number) {
    mutate((s) => {
      const p = s.players[pid]; p.disconnected = !p.disconnected;
      log(s, p.disconnected ? `${p.name} طلع من اللعبة · disconnected` : `${p.name} رجع اللعبة`);
    });
    const p = gsRef.current!.players[pid];
    if (p.disconnected) setGrant("disc");
    else if (grant === "disc") setGrant(null);
  }

  if (screen === "lobby" || !state || !me) {
    const toggle = (key: keyof Settings, label: string) => (
      <label className="toggle" key={key}>
        <span>{label}</span>
        <input type="checkbox" checked={!!settings[key]}
          onChange={(e) => setSettings({ ...settings, [key]: e.target.checked })} />
      </label>
    );
    return (
      <div className="page">
        <header className="top">
          <div><h1>{GAME_NAME}</h1><div className="sub">{GAME_TAGLINE}</div></div>
        </header>
        <main className="lobby">
          <section className="panel">
            <h2>اعمل أوضة والعب مع صحابك</h2>
            <label className="field">اسمك
              <input value={humanNames[0] ?? ""} onChange={(e) => setHumanNames([e.target.value, ...humanNames.slice(1)])} />
            </label>
            <label className="field">صحاب على نفس الجهاز (اسم في كل سطر، اختياري)
              <textarea rows={3} value={humanNames.slice(1).join("\n")}
                placeholder={"صاحبي\nصاحبتي"}
                onChange={(e) => setHumanNames([humanNames[0] ?? "", ...e.target.value.split("\n")])} />
            </label>
            <div className="row">
              <label className="field">عدد اللاعبين
                <select value={settings.maxPlayers} onChange={(e) => setSettings({ ...settings, maxPlayers: +e.target.value })}>
                  {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="field">فلوس البداية
                <select value={settings.startingCash} onChange={(e) => setSettings({ ...settings, startingCash: +e.target.value })}>
                  {[500, 1000, 1500, 2000, 2500, 3000].map((n) => <option key={n} value={n}>${n.toLocaleString()}</option>)}
                </select>
              </label>
              <label className="field">دخول بكود أوضة
                <input value={joinCode} placeholder="K7X2P" onChange={(e) => setJoinCode(e.target.value)} />
              </label>
            </div>
            <div className="toggles">
              {toggle("privateRoom", "أوضة خاصة")}
              {toggle("botsFill", "بوتس تملا الكراسي الفاضية")}
              {toggle("doubleRentFullSet", "إيجار مضاعف عند إكمال المجموعة")}
              {toggle("vacationCash", "فلوس الإجازة")}
              {toggle("auction", "مزاد لو رفضت تشتري")}
              {toggle("mortgage", "رهن البلدان")}
              {toggle("evenBuild", "بناء متساوي")}
              {toggle("randomizeOrder", "ترتيب لعب عشوائي")}
            </div>
            <button className="bigBtn" onClick={startGame}>ابدأ اللعب</button>
            <p className="note">اللعب الأونلاين الحقيقي جاهز في المشروع (PartyServer) وخطوات نشره في README، والنسخة دي بتشتغل محليًا ضد بوتس أو صحاب على نفس الجهاز.</p>
          </section>
        </main>
      </div>
    );
  }

  const tile = TILES[selected];
  const prop = state.props[selected];
  const ownerProps = prop.owner >= 0 ? ownedBy(state, prop.owner) : [];
  const buildC = tile.set ? SETS[tile.set].buildCost : 0;
  const rentTxt = tile.kind === "airport" ? "الإيجار من $25 لحد $200"
    : tile.kind === "utility" ? "الإيجار 4 أضعاف النرد"
    : tile.rent ? `الإيجار $${rentOf(state, selected, state.lastDice[0] + state.lastDice[1]) || tile.rent} · البيت $${buildC} · الفندق $${buildC}` : "";
  const myTurnProps = humanTurn && prop.owner === state.turn;
  const debtPlayer = state.phase === "debt" ? state.players.find((p) => p.alive && p.cash < 0) : undefined;

  return (
    <div className="page">
      <header className="top">
        <div><h1>{GAME_NAME}</h1>
          <div className="sub">خريطة البلدان القليلة · أوضة {roomCode} · البداية ${state.settings.startingCash.toLocaleString()}
            {state.settings.vacationCash && state.vacationPot > 0 ? ` · فلوس الإجازة $${state.vacationPot}` : ""}</div></div>
        <button className="pill" onClick={() => navigator.clipboard?.writeText(`${location.href}#${roomCode}`)}>انسخ اللينك</button>
      </header>
      <main className="game">
        <section className="boardWrap">
          <div className="board">
            {Array.from({ length: 121 }, (_, cell) => {
              const r = Math.floor(cell / 11), c = cell % 11;
              const idx = TILES.findIndex((_, i) => { const [tc, tr] = tileRC(i); return tc === c && tr === r; });
              if (idx < 0) return <div key={cell} style={{ visibility: "hidden" }} />;
              const t = TILES[idx], pr = state.props[idx];
              return (
                <button key={cell} className={`tile ${selected === idx ? "sel" : ""}`} onClick={() => setSelected(idx)}>
                  {t.set && <span className="band" style={{ background: SETS[t.set].color }} />}
                  {t.set
                    ? <span className="flag" style={{ background: flagBg(t.set) }} />
                    : <Icon kind={t.kind} />}
                  <span className="tname">{t.name.replace("سان فرانسيسكو", "سان فران.")}</span>
                  {t.price && <span className="tprice">${t.price}{pr.mortgaged ? " · مرهونة" : ""}</span>}
                  {pr.houses > 0 && <span className="houses">{Array.from({ length: pr.houses }, (_, k) =>
                    <span key={k} className={`house ${pr.houses === 5 ? "hotel" : ""}`} />)}</span>}
                  {pr.owner >= 0 && <span className="ownerBar" style={{ background: state.players[pr.owner].color }} />}
                </button>
              );
            })}
          </div>
          {state.players.map((p, k) => {
            const [c, r] = tileRC(displayPos[k] ?? p.pos);
            const off = [[-13, -13], [13, -13], [-13, 13], [13, 13], [0, -18]][k];
            return p.alive && (
              <div key={p.id} id={`token-${p.id}`} className="token"
                style={{
                  background: p.color,
                  left: `calc(${(c + 0.5) / 11 * 100}% + ${off[0]}px)`,
                  top: `calc(${(r + 0.5) / 11 * 100}% + ${off[1]}px)`,
                }}><i /><i /></div>
            );
          })}
          <div className="centre">
            <h2>{GAME_NAME}</h2>
            <p>{GAME_TAGLINE}</p>
            <div className="dice"><Die n={state.lastDice[0]} id="die1" /><Die n={state.lastDice[1]} id="die2" /></div>
            <div className="turnLabel">
              {state.phase === "over" ? `الفايز هو ${state.players[state.winner]?.name}`
                : me.bot ? `${me.name} بيلعب` : `دور ${me.name}`}
            </div>
            {humanTurn && state.phase === "roll" && (
              <button className="rollBtn" disabled={busy} onClick={() => void doRoll()}>ارمي النرد</button>
            )}
            {humanTurn && state.phase === "roll" && (
              <button className="ghostBtn" onClick={() => setTradeOpen(true)}>اعمل تريد</button>
            )}
            <div className="timerWrap">
              <div className="timerBar"><div className="timerFill"
                style={{ width: `${Math.min(100, Math.max(timer, 0) / 60 * 100)}%`, background: timer <= 10 ? "var(--coral)" : "var(--mint)" }} /></div>
              <div className="timerRow">
                <span>{Math.max(timer, 0)}s</span>
                {grant && <button className="grantBtn" onClick={grantTime}>
                  {grant === "disc" ? "اديله دقيقة زيادة عشان يرجع" : "اديله دقيقتين زيادة"}</button>}
              </div>
            </div>
            <div className="log">{state.log.slice(0, 3).map((l, i) => <div key={i}>{l}</div>)}</div>
          </div>
        </section>

        <aside>
          <div className="players">
            {state.players.map((p, k) => (
              <button key={p.id} className={`player ${k === state.turn && p.alive ? "active" : ""}`}
                style={{ opacity: p.alive ? 1 : 0.4 }} onClick={() => toggleDisc(p.id)} title="دوس عشان تجرب الانقطاع">
                <span className="avatar" style={{ background: p.color }}><i /><i /></span>
                <span className="pinfo">
                  <span className="pname">{p.name}{p.prison ? " · في السجن" : ""}
                    {p.disconnected && <span className="disc">disconnected · غير متصل</span>}</span>
                  <span className="pcash">${p.cash.toLocaleString()}</span>
                </span>
                <span className="pprops">{ownedBy(state, p.id).length} بلد</span>
              </button>
            ))}
          </div>

          <div className="card">
            <div className="cardHead"><span className="sun" /><span className="pyr" /><span className="pyr pyr2" /></div>
            <div className="cardBody">
              <div className="cardTitle">
                {tile.set && <span className="flag big" style={{ background: flagBg(tile.set) }} />}
                <h3>{tile.name}</h3>
                {tile.price && <span className="price">${tile.price}</span>}
              </div>
              {tile.price
                ? <>
                  <div className="chips"><span className="chip">{rentTxt}</span>
                    {prop.houses > 0 && <span className="chip">{prop.houses === 5 ? "فندق" : `${prop.houses} بيت`}</span>}
                    {prop.mortgaged && <span className="chip">مرهونة</span>}</div>
                  <div className="rentRow"><span>المالك</span>
                    <b>{prop.owner >= 0 ? `${state.players[prop.owner].name} · معاه ${ownerProps.length} بلد` : "لسه محدش"}</b></div>
                  {ownerProps.length > 0 && <div className="chips">
                    {ownerProps.map(({ t, i }) => <span key={i} className="chip">{t.name} <b>${t.price}</b></span>)}
                  </div>}
                </>
                : <p className="note">خانة خاصة.</p>}
              {state.phase === "buy" && humanTurn && selected === me.pos && (
                <div className="cardBtns">
                  <button className="buyBtn" onClick={humanBuy}>اشتري بـ ${tile.price}</button>
                  <button className="skipBtn" onClick={humanDecline}>عدّي</button>
                </div>
              )}
              {myTurnProps && (
                <div className="cardBtns wrap">
                  {canBuild(state, state.turn, selected) &&
                    <button className="buyBtn" onClick={() => mutate((s) => { build(s, s.turn, selected); })}>
                      ابني {prop.houses === 4 ? "فندق" : "بيت"} بـ ${buildC}</button>}
                  {prop.houses > 0 &&
                    <button className="skipBtn" onClick={() => mutate((s) => { sellHouse(s, s.turn, selected); })}>بيع بيت</button>}
                  {state.settings.mortgage && !prop.mortgaged && prop.houses === 0 &&
                    <button className="skipBtn" onClick={() => mutate((s) => { mortgage(s, s.turn, selected); })}>
                      ارهن وخد ${mortgageValue(selected)}</button>}
                  {prop.mortgaged &&
                    <button className="buyBtn" onClick={() => mutate((s) => { unmortgage(s, s.turn, selected); })}>
                      فك الرهن بـ ${unmortgageCost(selected)}</button>}
                </div>
              )}
            </div>
          </div>

          <div className="panel chat">
            <div className="chatLog">{chat.slice(-4).map((c, i) => <div key={i}>{c}</div>)}</div>
            <div className="chips">
              {["يلا بينا", "حظك حلو", "هفلّسك", "استنى عليا", "لعبة حلوة"].map((phrase) => (
                <button key={phrase} className="chip btn" onClick={() => setChat([...chat, `${me.name}: ${phrase}`])}>{phrase}</button>
              ))}
            </div>
          </div>
          <p className="note">دوس على أي بلد عشان تشوف سعرها وإيجارها وتكلفة تطويرها. دوس على لاعب عشان تجرب شكله وهو disconnected.</p>
        </aside>
      </main>

      {state.auction && (
        <div className="overlay"><div className="modal">
          <h3>مزاد على {TILES[state.auction.tile].name}</h3>
          <p>أعلى مزايدة: <b>${state.auction.bid}</b>
            {state.auction.leader >= 0 ? ` من ${state.players[state.auction.leader].name}` : " لسه محدش زايد"}</p>
          <div className="cardBtns">
            {[2, 10, 100].map((inc) => (
              <button key={inc} className="buyBtn" disabled={!humanTurn && state.players.every((p) => p.bot)}
                onClick={() => {
                  const bidder = state.players.find((p) => !p.bot && p.alive);
                  if (bidder) mutate((s) => { placeBid(s, bidder.id, (s.auction?.bid ?? 0) + inc); });
                }}>+${inc}</button>
            ))}
          </div>
          <p className="note">المزاد بيقفل لوحده لما الوقت يخلص، وكل مزايدة بتزود الوقت شوية.</p>
        </div></div>
      )}

      {debtPlayer && (
        <div className="overlay"><div className="modal">
          <h3>{debtPlayer.name} فلوسه خلصت</h3>
          <p>محتاج ${-debtPlayer.cash} عشان يكمل. حد ينقذه، أو يرهن بلاده، أو يفلس ويطلع.</p>
          <div className="cardBtns wrap">
            {state.players.filter((p) => p.alive && p.id !== debtPlayer.id && p.cash >= -debtPlayer.cash + 50).map((p) => (
              <button key={p.id} className="buyBtn" onClick={() => {
                mutate((s) => { bailOut(s, p.id, debtPlayer.id); });
                void afterAction();
              }}>{p.name} ينقذه</button>
            ))}
            <button className="skipBtn" onClick={() => {
              mutate((s) => { botRaiseCash(s, debtPlayer.id); if (s.players[debtPlayer.id].cash >= 0) s.phase = "roll"; });
              if ((gsRef.current?.players[debtPlayer.id].cash ?? -1) >= 0) void afterAction();
            }}>ارهن بلاده</button>
            <button className="dangerBtn" onClick={() => {
              mutate((s) => declareBankrupt(s, debtPlayer.id));
              if (gsRef.current?.phase !== "over") endTurnFlow();
            }}>يفلس ويطلع</button>
          </div>
        </div></div>
      )}

      {tradeOpen && (
        <TradeModal state={state} onClose={() => setTradeOpen(false)}
          onSend={(o) => {
            setTradeOpen(false);
            const target = state.players[o.to];
            if (target.bot) {
              if (botAcceptsTrade(state, o)) { mutate((s) => { executeTrade(s, o); }); }
              else mutate((s) => log(s, `${target.name} رفض التريد`));
            } else setOffer(o);
          }} />
      )}
      {offer && (
        <div className="overlay"><div className="modal">
          <h3>عرض تريد من {state.players[offer.from].name}</h3>
          <p>هيديك ${offer.giveCash} و{offer.giveProps.map((i) => TILES[i].name).join("، ") || "من غير بلاد"}،
            وياخد ${offer.getCash} و{offer.getProps.map((i) => TILES[i].name).join("، ") || "من غير بلاد"}.</p>
          <div className="cardBtns">
            <button className="buyBtn" onClick={() => { mutate((s) => { executeTrade(s, offer); }); setOffer(null); }}>اقبل</button>
            <button className="skipBtn" onClick={() => { mutate((s) => log(s, `${s.players[offer.to].name} رفض التريد`)); setOffer(null); }}>ارفض</button>
          </div>
        </div></div>
      )}

      {state.phase === "over" && (
        <div className="overlay"><div className="modal winner">
          <div className="sub">{GAME_NAME}</div>
          <h2>الفايز هو <span>{state.players[state.winner]?.name}</span></h2>
          <p>آخر واحد واقف هو اللي كسب</p>
          <button className="bigBtn" onClick={() => setScreen("lobby")}>العب تاني</button>
        </div></div>
      )}
    </div>
  );
}

function TradeModal({ state, onClose, onSend }: {
  state: GameState; onClose: () => void; onSend: (o: TradeOffer) => void;
}) {
  const from = state.turn;
  const others = state.players.filter((p) => p.alive && p.id !== from);
  const [to, setTo] = useState(others[0]?.id ?? -1);
  const [giveCash, setGiveCash] = useState(0);
  const [getCash, setGetCash] = useState(0);
  const [giveProps, setGiveProps] = useState<number[]>([]);
  const [getProps, setGetProps] = useState<number[]>([]);
  const toggle = (list: number[], set: (v: number[]) => void, i: number) =>
    set(list.includes(i) ? list.filter((x) => x !== i) : [...list, i]);
  return (
    <div className="overlay"><div className="modal wide">
      <h3>اعمل تريد</h3>
      <label className="field">مع مين
        <select value={to} onChange={(e) => { setTo(+e.target.value); setGetProps([]); }}>
          {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div className="tradeCols">
        <div>
          <h4>هتدي</h4>
          <label className="field">فلوس<input type="number" min={0} value={giveCash}
            onChange={(e) => setGiveCash(Math.max(0, +e.target.value))} /></label>
          {ownedBy(state, from).map(({ t, i }) => (
            <label key={i} className="check"><input type="checkbox" checked={giveProps.includes(i)}
              onChange={() => toggle(giveProps, setGiveProps, i)} /> {t.name} (${t.price})</label>
          ))}
        </div>
        <div>
          <h4>هتاخد</h4>
          <label className="field">فلوس<input type="number" min={0} value={getCash}
            onChange={(e) => setGetCash(Math.max(0, +e.target.value))} /></label>
          {ownedBy(state, to).map(({ t, i }) => (
            <label key={i} className="check"><input type="checkbox" checked={getProps.includes(i)}
              onChange={() => toggle(getProps, setGetProps, i)} /> {t.name} (${t.price})</label>
          ))}
        </div>
      </div>
      <div className="cardBtns">
        <button className="buyBtn" onClick={() => onSend({ from, to, giveCash, getCash, giveProps, getProps })}>ابعت العرض</button>
        <button className="skipBtn" onClick={onClose}>إلغاء</button>
      </div>
    </div></div>
  );
}
