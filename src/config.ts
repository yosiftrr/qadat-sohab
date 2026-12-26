// اسم اللعبة — غيّره من هنا بس، بيظهر في كل حتة.
export const GAME_NAME = "قعدة صحاب";
export const GAME_TAGLINE = "اشتري مدن · ازرع علمك · فلّس صحابك";

// عنوان سيرفر اللعبة (relay على Cloudflare Workers + Durable Objects).
// بعد نشر الـ Worker (خطواته في cloudflare/README.md) هيطلع عنوان شكله
// qadat-sohab.<حسابك>.workers.dev — حط العنوان النهائي هنا بدل الـ
// placeholder اللي تحت (أو حط VITE_SERVER_URL وقت البيلد).
// التطوير المحلي: لو الصفحة شغالة من localhost بنتصل بسيرفر محلي على 8787
// (شغّله بـ npx wrangler dev جوه مجلد cloudflare/) إلا لو VITE_SERVER_URL محطوط.
const PLACEHOLDER_SERVER_URL = "wss://qadat-sohab.tameryoussef051.workers.dev";
const envUrl = import.meta.env.VITE_SERVER_URL as string | undefined;
const isLocal = typeof location !== "undefined"
  && (location.hostname === "localhost" || location.hostname === "127.0.0.1");
export const SERVER_URL = envUrl || (isLocal
  ? "ws://localhost:8787"
  : PLACEHOLDER_SERVER_URL);

// العنوان لسه placeholder؟ اللعبة تقول كده صراحة بدل ما تعلّق في الاتصال.
export const SERVER_CONFIGURED = !SERVER_URL.includes("YOUR-SUBDOMAIN");
export const SERVER_NOT_READY_MSG =
  "سيرفر اللعبة لسه متنشرش على Cloudflare، فالأونلاين مش شغال دلوقتي. انشره الأول (الخطوات في cloudflare/README.md) وحط عنوانه في src/config.ts";
