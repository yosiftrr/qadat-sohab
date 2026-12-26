# سيرفر قعدة صحاب على Cloudflare

ده سيرفر relay خفيف على Cloudflare Workers + Durable Objects: كل أوضة
ليها Durable Object لوحدها بكودها، بيمرر الرسايل بين اللي عمل الأوضة
(الأدمن/الهوست) وصحابه الضيوف وبيبلغ عن الحضور والانقطاع. محرك اللعبة
نفسه شغال في متصفح الأدمن زي ما هو، فالأدمن لازم يفضل فاتح اللعبة طول
ما بتلعبوا. الخطة المجانية كفاية ومش محتاجة فيزا.

## النشر خطوة خطوة (مرة واحدة بس، من غير فيزا)

1. ادخل [dash.cloudflare.com](https://dash.cloudflare.com) واعمل حساب
   مجاني بالإيميل (أو سجّل دخول لو عندك حساب). مش هيطلب فيزا.
2. من الشمال اختار **Workers & Pages**، وبعدين **Create application**
   (أو **Create**)، وبعدين **Workers**، وبعدين
   **Import a repository** (ربط GitHub).
3. وصّل حساب GitHub لو طلب، واختار ريبو اللعبة `qadat-sohab`.
4. في إعدادات البناء حط القيم دي بالظبط:
   - **Project name**: `qadat-sohab`
   - **Root directory** (أو Path): `cloudflare`
   - **Build command**: `npm install`
   - **Deploy command**: `npx wrangler deploy`
5. دوس **Save and Deploy** (أو **Deploy**) واستنى لما النشر يخلص.
   Cloudflare هيقرا `wrangler.toml` اللي في مجلد `cloudflare/` لوحده
   وهيعمل الـ Durable Object المطلوب.
6. بعد النشر هيظهر عنوان الـ Worker، شكله:
   `https://qadat-sohab.<اسم-حسابك>.workers.dev`
   افتحه في المتصفح — لو ظهرت رسالة «OK — qadat-sohab relay شغال»
   يبقى السيرفر عايش.
7. **ابعت العنوان ده لحمو** عشان يحطه في اللعبة
   (`SERVER_URL` في `src/config.ts` بيبقى
   `wss://qadat-sohab.<اسم-حسابك>.workers.dev`) وينشر اللعبة من جديد.
   لحد ما ده يحصل اللعبة هتقول «سيرفر اللعبة لسه متنشرش» بدل ما تعلّق.

بعد كده أي تعديل يترفع على الريبو في مجلد `cloudflare/` هيتنشر لوحده.

## ملحوظة الخطة المجانية

مفيش نوم زي Render: الـ Worker بيرد على طول. حدود الخطة المجانية
(طلبات وWebSocket) أكتر بكتير من اللي لعبة صحاب محتاجاه.

## تشغيل محلي

```bash
cd cloudflare
npm install
npx wrangler dev   # بيشتغل على http://localhost:8787
npm test           # اختبارات منطق الـ relay والـ Durable Object
```

واللعبة محليًا (`npm run dev` من مجلد اللعبة) بتتصل بالسيرفر المحلي
لوحدها لما تكون شغالة من localhost.
