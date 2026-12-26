// ساوند إفيكتس متصنعة بـ WebAudio، من غير ملفات صوت
let ctx: AudioContext | null = null;
export let soundOn = typeof localStorage === "undefined" || localStorage.getItem("qadat-sound") !== "off";
export function setSoundOn(on: boolean) {
  soundOn = on;
  try { localStorage.setItem("qadat-sound", on ? "on" : "off"); } catch { /* ignore */ }
}
function ac(): AudioContext | null {
  if (!soundOn) return null;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch { return null; }
}
function tone(freq: number, at: number, dur: number, type: OscillatorType = "sine", vol = 0.16, slideTo?: number) {
  const c = ac(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain();
  const t = c.currentTime + at;
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
function noise(at: number, dur: number, vol = 0.12, freq = 1800) {
  const c = ac(); if (!c) return;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = freq; f.Q.value = 0.9;
  const g = c.createGain(); g.gain.value = vol;
  src.connect(f).connect(g).connect(c.destination);
  src.start(c.currentTime + at);
}
export type SoundName = "dice" | "buy" | "develop" | "hotel" | "sell" | "set" | "win" | "turn" | "prison" | "pay";
export function playSound(name: SoundName) {
  if (!ac()) return;
  switch (name) {
    case "dice": // خشخشة نرد وبعدين خبطة الوقوع
      for (let i = 0; i < 7; i++) noise(i * 0.07, 0.045, 0.1, 1400 + Math.random() * 1600);
      noise(0.55, 0.09, 0.2, 700); tone(180, 0.55, 0.12, "triangle", 0.12, 90);
      break;
    case "buy": // كاشير وعملات
      tone(880, 0, 0.14, "triangle", 0.18); tone(1318, 0.09, 0.2, "triangle", 0.18);
      for (let i = 0; i < 5; i++) tone(1900 + Math.random() * 900, 0.16 + i * 0.05, 0.09, "sine", 0.1);
      break;
    case "develop": // مطرقة وبنا طالع
      for (let i = 0; i < 3; i++) { noise(i * 0.13, 0.06, 0.22, 900); tone(140, i * 0.13, 0.1, "triangle", 0.16, 80); }
      tone(523, 0.42, 0.14, "triangle", 0.15); tone(659, 0.54, 0.14, "triangle", 0.15); tone(784, 0.66, 0.24, "triangle", 0.17);
      break;
    case "hotel":
      for (let i = 0; i < 4; i++) { noise(i * 0.11, 0.06, 0.22, 900); }
      [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.48 + i * 0.12, 0.3, "triangle", 0.17));
      break;
    case "sell":
      tone(1046, 0, 0.14, "triangle", 0.15); tone(784, 0.1, 0.2, "triangle", 0.15);
      break;
    case "set": // فانفير إكمال مجموعة
      [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, i * 0.11, 0.34, "triangle", 0.18));
      break;
    case "win":
      [523, 659, 784, 1046, 784, 1046, 1318].forEach((f, i) => tone(f, i * 0.16, 0.4, "triangle", 0.19));
      break;
    case "turn": tone(988, 0, 0.16, "sine", 0.12); tone(1318, 0.12, 0.2, "sine", 0.12); break;
    case "prison": tone(392, 0, 0.3, "square", 0.07, 196); noise(0.05, 0.18, 0.14, 500); break;
    case "pay": tone(659, 0, 0.12, "triangle", 0.13); tone(494, 0.09, 0.18, "triangle", 0.13); break;
  }
}
