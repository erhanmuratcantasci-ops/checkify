import { Router, Request, Response } from 'express';
import { Prisma } from '../../generated/prisma';
import prisma from '../lib/prisma';
import { stripe, DASHBOARD_URL } from '../lib/stripe';
import { authenticate, AuthRequest } from '../middleware/auth';
import {
  PlanType,
  BillingCycle,
  getStripePriceId,
  getPlanByStripePriceId,
} from '../lib/plans';
import { addCreditsFromCheckout } from './credits';
import { logSecurityEvent } from '../lib/securityLog';

const router = Router();

// Stripe tip namespace'i (Stripe.Checkout.Session vb.) CJS default import'tan
// erişilemiyor; tipleri SDK metod dönüşlerinden türetiyoruz (type-safe).
type StripeEvent = ReturnType<typeof stripe.webhooks.constructEvent>;
type CheckoutSession = Awaited<ReturnType<typeof stripe.checkout.sessions.retrieve>>;
type StripeSubscription = Awaited<ReturnType<typeof stripe.subscriptions.retrieve>>;
type StripeInvoice = Awaited<ReturnType<typeof stripe.invoices.retrieve>>;

// Subscription bitiş tarihi — Stripe akışında authoritative kaynak webhook'tur;
// burada cycle'a göre yaklaşık hesaplıyoruz (UI'da plan rozeti için yeterli).
function computeExpiry(cycle: BillingCycle): Date {
  const days = cycle === 'yearly' ? 365 : 30;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

// Kullanıcının Stripe customer'ını döndür; yoksa oluşturup User'a kaydet.
async function getOrCreateCustomer(user: {
  id: number;
  email: string;
  name: string | null;
  stripeCustomerId: string | null;
}): Promise<string> {
  if (user.stripeCustomerId) return user.stripeCustomerId;

  const customer = await stripe.customers.create({
    email: user.email,
    name: user.name ?? undefined,
    metadata: { userId: String(user.id) },
  });

  await prisma.user.update({
    where: { id: user.id },
    data: { stripeCustomerId: customer.id },
  });

  return customer.id;
}

// POST /billing/checkout { plan, billingCycle } — Hosted Checkout session aç
router.post('/checkout', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  const { plan, billingCycle = 'monthly' } = req.body as {
    plan?: string;
    billingCycle?: string;
  };

  if (!plan || !['STARTER', 'PRO', 'BUSINESS'].includes(plan)) {
    res.status(400).json({ error: 'Geçerli plan: STARTER, PRO, BUSINESS' });
    return;
  }
  if (!['monthly', 'yearly'].includes(billingCycle)) {
    res.status(400).json({ error: 'billingCycle: monthly veya yearly' });
    return;
  }

  const priceId = getStripePriceId(plan as PlanType, billingCycle as BillingCycle);
  if (!priceId) {
    res.status(500).json({ error: 'Bu plan için Stripe price yapılandırılmamış' });
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { id: true, email: true, name: true, stripeCustomerId: true },
  });
  if (!user) {
    res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    return;
  }

  try {
    const customerId = await getOrCreateCustomer(user);

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: String(user.id),
      metadata: { userId: String(user.id), plan, billingCycle },
      subscription_data: {
        metadata: { userId: String(user.id), plan, billingCycle },
      },
      success_url: `${DASHBOARD_URL}/pricing?checkout=success`,
      cancel_url: `${DASHBOARD_URL}/pricing?checkout=cancel`,
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('[billing] checkout error:', err);
    res.status(502).json({ error: 'Stripe checkout oluşturulamadı' });
  }
});

// POST /billing/portal — müşteri Billing Portal'a yönlensin (kart/iptal yönetimi)
router.post('/portal', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { stripeCustomerId: true },
  });

  if (!user?.stripeCustomerId) {
    res.status(400).json({ error: 'Henüz bir aboneliğiniz yok' });
    return;
  }

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: `${DASHBOARD_URL}/pricing`,
    });
    res.json({ url: session.url });
  } catch (err) {
    console.error('[billing] portal error:', err);
    res.status(502).json({ error: 'Billing portal oluşturulamadı' });
  }
});

// --- Webhook event işleyicileri ---

async function handleCheckoutCompleted(session: CheckoutSession): Promise<void> {
  // One-time kredi ödemesi mi, abonelik mi? metadata.kind ile ayır.
  if (session.metadata?.['kind'] === 'credits') {
    await addCreditsFromCheckout({
      userId: Number(session.metadata['userId']),
      creditType: session.metadata['creditType'],
      creditAmount: Number(session.metadata['creditAmount']),
      sessionId: session.id,
      amountTotal: session.amount_total, // minor units (pence); fatura/audit için
    });
    return;
  }

  // Abonelik akışı (kind yok veya 'subscription').
  const userId = Number(session.client_reference_id || session.metadata?.['userId']);
  const plan = session.metadata?.['plan'] as PlanType | undefined;
  const billingCycle = (session.metadata?.['billingCycle'] as BillingCycle | undefined) ?? 'monthly';
  if (!userId || !plan) return;

  const subscriptionId =
    typeof session.subscription === 'string' ? session.subscription : session.subscription?.id ?? null;
  const customerId =
    typeof session.customer === 'string' ? session.customer : session.customer?.id ?? null;

  await prisma.user.update({
    where: { id: userId },
    data: {
      plan,
      billingCycle,
      planExpiresAt: computeExpiry(billingCycle),
      stripeSubscriptionId: subscriptionId,
      ...(customerId ? { stripeCustomerId: customerId } : {}),
    },
  });
}

async function handleSubscriptionUpdated(sub: StripeSubscription): Promise<void> {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const priceId = sub.items.data[0]?.price.id;
  const match = priceId ? getPlanByStripePriceId(priceId) : null;

  const user = await prisma.user.findFirst({ where: { stripeCustomerId: customerId } });
  if (!user) return;

  // Eşleşen plan yoksa (price env'de tanımsız) sadece subscription id'yi senkronla.
  if (!match) {
    await prisma.user.update({ where: { id: user.id }, data: { stripeSubscriptionId: sub.id } });
    return;
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      plan: match.plan,
      billingCycle: match.billingCycle,
      planExpiresAt: computeExpiry(match.billingCycle),
      stripeSubscriptionId: sub.id,
    },
  });
}

async function handleSubscriptionDeleted(sub: StripeSubscription): Promise<void> {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const user = await prisma.user.findFirst({ where: { stripeCustomerId: customerId } });
  if (!user) return;

  await prisma.user.update({
    where: { id: user.id },
    data: { plan: 'FREE', planExpiresAt: null, stripeSubscriptionId: null },
  });
}

// POST /billing/webhook — Stripe imza doğrulamalı, raw body (index.ts'te express.raw)
router.post('/webhook', async (req: Request, res: Response): Promise<void> => {
  const sig = req.headers['stripe-signature'];
  const rawBody = req.body as Buffer;
  const secret = process.env['STRIPE_WEBHOOK_SECRET'] || '';

  if (!sig || !Buffer.isBuffer(rawBody) || !secret) {
    res.status(400).json({ error: 'Geçersiz webhook isteği' });
    return;
  }

  let event: StripeEvent;
  try {
    event = stripe.webhooks.constructEvent(rawBody, sig, secret);
  } catch (err) {
    console.error('[billing] webhook imza doğrulanamadı:', err);
    res.status(400).json({ error: 'İmza doğrulanamadı' });
    return;
  }

  // Idempotency — aynı event iki kez işlenmesin.
  const existing = await prisma.webhookEvent.findUnique({ where: { stripeEventId: event.id } });
  if (existing) {
    res.status(200).json({ received: true, duplicate: true });
    return;
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed':
        await handleCheckoutCompleted(event.data.object as CheckoutSession);
        break;
      case 'customer.subscription.updated':
        await handleSubscriptionUpdated(event.data.object as StripeSubscription);
        break;
      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(event.data.object as StripeSubscription);
        break;
      case 'invoice.paid': {
        const invoice = event.data.object as StripeInvoice;
        console.log(`[billing] invoice.paid — customer=${String(invoice.customer)} amount=${invoice.amount_paid}`);
        break;
      }
      case 'invoice.payment_failed': {
        const invoice = event.data.object as StripeInvoice;
        await logSecurityEvent(
          'stripe',
          '/billing/webhook',
          `invoice.payment_failed customer=${String(invoice.customer)} amount=${invoice.amount_due}`,
        );
        break;
      }
      default:
        // İşlenmeyen event tipleri — yine de idempotency için kaydedilir.
        break;
    }

    await prisma.webhookEvent.create({
      data: {
        stripeEventId: event.id,
        type: event.type,
        payload: event.data.object as unknown as Prisma.InputJsonValue,
      },
    });

    res.status(200).json({ received: true });
  } catch (err) {
    console.error('[billing] webhook işleme hatası:', err);
    // 5xx → Stripe retry eder; WebhookEvent yazılmadığı için tekrar işlenir.
    res.status(500).json({ error: 'Webhook işlenemedi' });
  }
});

export default router;
