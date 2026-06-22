# Stripe Abonelik — Lokal Test (TEST MODE)

Bu doküman Chekkify SaaS Stripe entegrasyonunu **test mode**'da lokal olarak
denemek içindir. Canlı key / banka yok.

## 1. Stripe Dashboard'da Product + Price kur (test mode)

Stripe Dashboard → **Test mode** açık → Product catalog:

- Her plan için bir Product oluştur: **Starter**, **Pro**, **Business**.
- Her Product'a **2 recurring Price** ekle (currency = **GBP**):
  - Monthly (aylık)
  - Yearly (yıllık)
- Toplam 6 Price ID (`price_...`) çıkar.

> Fiyatlar şu an placeholder (Starter £9/£7, Pro £29/£24, Business £79/£65).
> Gerçek rakam netleşince hem Stripe'ta hem `backend/src/lib/plans.ts`'te güncelle.

## 2. Env değişkenleri

`backend/.env` (gerçek test değerleriyle doldur — `.env.example` placeholder):

```
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...        # adım 4'te stripe listen verir
STRIPE_PRICE_STARTER_MONTHLY=price_...
STRIPE_PRICE_STARTER_YEARLY=price_...
STRIPE_PRICE_PRO_MONTHLY=price_...
STRIPE_PRICE_PRO_YEARLY=price_...
STRIPE_PRICE_BUSINESS_MONTHLY=price_...
STRIPE_PRICE_BUSINESS_YEARLY=price_...
DASHBOARD_URL=http://localhost:3000    # checkout success/cancel + portal return
```

`dashboard/.env.local`:

```
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_...
```

## 3. Migration (lokal DB)

Zaten uygulandı (`20260602192244_add_stripe_fields`). Yeniden kurulumda:

```bash
cd backend && npx prisma migrate deploy
```

## 4. Stripe CLI ile webhook forward (SEN çalıştır)

```bash
# Stripe CLI kurulu değilse: brew install stripe/stripe-cli/stripe
stripe login

# Backend localhost:3001'de çalışırken webhook'ları yönlendir:
stripe listen --forward-to localhost:3001/billing/webhook
```

`stripe listen` ekrana bir **`whsec_...`** signing secret basar →
onu `backend/.env`'deki `STRIPE_WEBHOOK_SECRET`'a yaz → backend'i **yeniden başlat**.

## 5. Akışı test et

İki yol:

**A) Gerçek checkout (önerilen):**
1. `cd backend && npm run dev` (port 3001) + `cd dashboard && npm run dev` (port 3000)
2. Dashboard → `/pricing` → bir plana **Yükselt** → Stripe Hosted Checkout açılır
3. Test kartı: `4242 4242 4242 4242`, son kullanma ileri tarih, herhangi CVC/posta kodu
4. Ödeme sonrası `/pricing?checkout=success`'a döner; `stripe listen` terminalinde
   `checkout.session.completed` → 200 görmelisin
5. **Aboneliği yönet** butonu → Billing Portal açılır (kart/iptal)

**B) CLI ile event tetikle (UI'sız):**
```bash
stripe trigger checkout.session.completed
stripe trigger customer.subscription.updated
stripe trigger customer.subscription.deleted
stripe trigger invoice.payment_failed
```
> Not: `trigger` sentetik veri üretir; `client_reference_id`/metadata gerçek user'a
> bağlı olmadığından DB güncellemesi no-op olabilir. Uçtan uca doğrulama için (A) yolu.

## 6. Doğrulama (DB)

```bash
# Webhook idempotency kaydı yazıldı mı:
psql "$DATABASE_URL" -c 'SELECT "stripeEventId","type","processedAt" FROM "WebhookEvent" ORDER BY "processedAt" DESC LIMIT 5;'

# Kullanıcı planı + stripe alanları senkron mu:
psql "$DATABASE_URL" -c 'SELECT id,email,plan,"planExpiresAt","stripeCustomerId","stripeSubscriptionId" FROM "User" WHERE "stripeCustomerId" IS NOT NULL;'
```

Beklenen: `checkout.session.completed` sonrası ilgili user'ın `plan` güncellenmiş,
`stripeCustomerId` + `stripeSubscriptionId` dolu; aynı event ID ikinci kez gelirse
`WebhookEvent` unique constraint sayesinde **skip** (duplicate:true) edilir.

## Notlar

- `POST /plans/upgrade` artık **410 Gone** döner — plan değişimi yalnızca
  `POST /billing/checkout` (Stripe Checkout) üzerinden.
- Webhook imzası `STRIPE_WEBHOOK_SECRET` ile doğrulanır; eksikse/yanlışsa 400.
- Webhook 5sn içinde 200 döner; işleme hatasında 500 → Stripe retry eder
  (idempotency `WebhookEvent` ile korunur).
