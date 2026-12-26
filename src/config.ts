// اسم اللعبة — غيّره من هنا بس، بيظهر في كل حتة.
export const GAME_NAME = "قعدة صحاب";
export const GAME_TAGLINE = "اشتري مدن · ازرع علمك · فلّس صحابك";

// عنوان سيرفر اللعبة (relay على Render). لو اسم الخدمة على Render اتغير
// عن qadat-sohab، غيّر العنوان هنا بس (أو حط VITE_SERVER_URL وقت البيلد).
// التطوير المحلي: لو الصفحة شغالة من localhost بنتصل بسيرفر محلي على 8787
// (شغّله بـ npm start جوه مجلد server/) إلا لو VITE_SERVER_URL محطوط.
const envUrl = import.meta.env.VITE_SERVER_URL as string | undefined;
const isLocal = typeof location !== "undefined"
  && (location.hostname === "localhost" || location.hostname === "127.0.0.1");
export const SERVER_URL = envUrl || (isLocal
  ? "ws://localhost:8787"
  : "wss://qadat-sohab.onrender.com");
