# Chekkify — Proje Notları

Shopify kapıda ödeme (COD) "akıllı onay" uygulaması.
- **Backend:** Express 5 + Prisma 5.22 + BullMQ/ioredis (`backend/`), prod: Railway (`api.chekkify.com`)
- **Dashboard:** Next.js 16 + React 19 (`dashboard/`), prod: Vercel (`chekkify.com`)

## Test

- **Komut:** `cd backend && npm test` (vitest + supertest). Test dosyaları `backend/test/`.
- **Test DB:** izole `checkify_test`. `test/globalSetup.ts` her koşuda drop + create +
  `prisma migrate deploy` yapar, teardown'da drop eder.
  **Lokal `checkify` ve prod DB'ye ASLA yazma** — testler yalnızca `checkify_test` üzerinde.
- DB URL'i lokal `DATABASE_URL`'den türetilir (`/checkify` → `/checkify_test`),
  `vitest.config.ts` `test.env` ile inject edilir.
- `tsconfig.json` `include: ["src"]` → test dosyaları `npm run build`'e girmez.
- Dış servisler (Stripe SDK, Shopify App Events/Partner API, fetch) mock'lanır; gerçek
  credential gerektiren testler staging'de.

## Migration kuralı

- Migration'ı `prisma migrate diff` + **geçici shadow DB** ile üret
  (`--from-migrations ./prisma/migrations --to-schema-datamodel ... --shadow-database-url <geçici>`),
  shadow DB'yi sonra düşür. Diff'i onaya göster, sonra uygula.
- Uygulama yalnızca **lokal `checkify` + `checkify_test`**'e (`migrate deploy`).
- **Prod (Railway) DB'ye hiçbir prisma/migration komutu çalıştırma.**

## Branch kuralı

- **Default branch'e (master) doğrudan commit etme.** `feat/*` (veya `chore/*`) branch aç → PR.
- Commit/push yalnızca istendiğinde.

## Billing mimarisi (hibrit)

İki ödeme kanalı, tek kullanıcı modeli — ayrım `User.billingSource` (`STRIPE` | `SHOPIFY`).

- **chekkify.com SaaS → Stripe** (test mode):
  - Abonelik: Hosted Checkout + Billing Portal (`/billing/*`), `WebhookEvent` idempotency.
  - Ekstra kredi: one-time Checkout (`/credits/extra`, `mode: payment`), kredi webhook'ta eklenir.
  - `POST /plans/upgrade` deprecated → **410 Gone**.
- **Shopify embedded → App Pricing + App Events** (Built for Shopify kural 1.2: harici/Stripe
  ödemeye yönlendirme YOK):
  - Abonelik: Shopify hosted plan sayfası; durum Partner API `activeSubscription` ile okunur,
    cache (TTL 15dk + `app_subscriptions/update` webhook invalidate). `status≠ACTIVE → FREE`.
  - Usage: **pure-usage** — her başarılı SMS/WhatsApp gönderiminde App Events API'ye event
    (`value` gönderir, fiyat değil; meter Partner Dashboard'da). İki katman idempotency
    (`AppUsageEvent @unique` + Shopify `idempotency_key`). SHOPIFY-only, fire-and-forget.
- `getEffectivePlan()` plan'ı tek kaynaktan çözer: STRIPE → `User.plan`; SHOPIFY → cache.
  `billingSource` web kayıt → STRIPE, Shopify OAuth install → SHOPIFY (aktif Stripe sub'lı
  user'da edge guard: STRIPE korunur).

## Açık PR zinciri (staging testi sonrası SIRAYLA merge)

- **#17** — Stripe abonelik (`feat/stripe-billing`, base master)
- **#18** — Stripe ekstra kredi / one-time (`feat/stripe-credits`, base #17)
- **#19** — Shopify embedded billing (`feat/shopify-billing`, base #18)

Hepsi mock/sentetik test ile yeşil; gerçek doğrulama: Stripe test kartı + Shopify dev store
$0 private plan (staging). Merge sırası bozulmamalı (chain).

## Lint baseline

- Dashboard `eslint`: **11 hata / 7 uyarı** pre-existing (daha katı `react-hooks` plugin
  sürümünden; dokunmadığımız dosyalarda). Değişiklik sonrası bu sayı artmamalı —
  regresyon kontrolü için referans.
