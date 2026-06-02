import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  createCustomer: vi.fn(),
  createCheckout: vi.fn(),
  createPortal: vi.fn(),
}));

vi.mock('stripe', async (importOriginal) => {
  const actual = (await importOriginal()) as { default?: new (k: string) => unknown };
  const RealStripe = (actual.default ?? actual) as new (k: string) => { webhooks: unknown };
  const real = new RealStripe('sk_test_dummy');
  class MockStripe {
    customers = { create: mocks.createCustomer };
    checkout = { sessions: { create: mocks.createCheckout } };
    billingPortal = { sessions: { create: mocks.createPortal } };
    webhooks = real.webhooks; // gerçek imza üretimi/doğrulama
  }
  return { default: MockStripe };
});

import Stripe from 'stripe';
import { buildApp, makeToken, resetDb, createUser, prisma } from './helpers';

const app = buildApp();
const SECRET = process.env['STRIPE_WEBHOOK_SECRET'] as string;
const signer = new Stripe('sk_test_dummy');

// kind:'credits' içeren bir checkout.session.completed event'i imzalayıp gönder.
function postCreditsWebhook(
  opts: { userId: number; creditType: string; creditAmount: number; sessionId?: string; eventId?: string; amountTotal?: number },
) {
  const event = {
    id: opts.eventId ?? 'evt_credits_1',
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: opts.sessionId ?? 'cs_credits_1',
        object: 'checkout.session',
        mode: 'payment',
        amount_total: opts.amountTotal ?? 1200,
        metadata: {
          kind: 'credits',
          userId: String(opts.userId),
          creditType: opts.creditType,
          creditAmount: String(opts.creditAmount),
        },
      },
    },
  };
  const payload = JSON.stringify(event);
  const sig = signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return request(app)
    .post('/billing/webhook')
    .set('content-type', 'application/json')
    .set('stripe-signature', sig)
    .send(payload);
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  mocks.createCheckout.mockResolvedValue({ id: 'cs_credits_new', url: 'https://checkout.stripe.test/cs_credits_new' });
});

describe('POST /credits/extra — checkout session', () => {
  it('geçerli paket → mode payment + doğru price/metadata, {url} döner, kredi EKLENMEZ', async () => {
    const user = await createUser({ plan: 'PRO' });
    const res = await request(app)
      .post('/credits/extra')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ type: 'sms', credits: 1000 });

    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://checkout.stripe.test/cs_credits_new');
    expect(mocks.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        line_items: [{ price: 'price_test_sms_1000', quantity: 1 }],
        client_reference_id: String(user.id),
        metadata: expect.objectContaining({
          kind: 'credits',
          userId: String(user.id),
          creditType: 'sms',
          creditAmount: '1000',
        }),
      }),
    );

    // Kredi henüz eklenmemiş olmalı (ödeme webhook'ta tamamlanır).
    const after = await prisma.user.findUnique({ where: { id: user.id } });
    expect(after?.smsCredits).toBe(0);
    const tx = await prisma.creditTransaction.count({ where: { userId: user.id } });
    expect(tx).toBe(0);
  });

  it('geçersiz paket (olmayan credits) → 400', async () => {
    const user = await createUser({ plan: 'PRO' });
    const res = await request(app)
      .post('/credits/extra')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ type: 'sms', credits: 777 });
    expect(res.status).toBe(400);
    expect(mocks.createCheckout).not.toHaveBeenCalled();
  });

  it('geçersiz type → 400', async () => {
    const user = await createUser({ plan: 'PRO' });
    const res = await request(app)
      .post('/credits/extra')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ type: 'email', credits: 1000 });
    expect(res.status).toBe(400);
  });

  it('FREE plan → 403', async () => {
    const user = await createUser({ plan: 'FREE' });
    const res = await request(app)
      .post('/credits/extra')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ type: 'sms', credits: 1000 });
    expect(res.status).toBe(403);
    expect(res.body.upgrade).toBe(true);
    expect(mocks.createCheckout).not.toHaveBeenCalled();
  });

  it('auth yok → 401', async () => {
    const res = await request(app).post('/credits/extra').send({ type: 'sms', credits: 1000 });
    expect(res.status).toBe(401);
  });
});

describe('webhook credits branch (checkout.session.completed, kind=credits)', () => {
  it('doğru krediyi ekler + CreditTransaction (stripeSessionId) yazar, plan değişmez', async () => {
    const user = await createUser({ plan: 'PRO' });
    const res = await postCreditsWebhook({
      userId: user.id,
      creditType: 'whatsapp',
      creditAmount: 2500,
      sessionId: 'cs_credits_abc',
      amountTotal: 1500,
    });
    expect(res.status).toBe(200);

    const after = await prisma.user.findUnique({ where: { id: user.id } });
    expect(after?.whatsappCredits).toBe(2500);
    expect(after?.smsCredits).toBe(0);
    expect(after?.plan).toBe('PRO'); // plan değişmedi

    const tx = await prisma.creditTransaction.findFirst({ where: { userId: user.id } });
    expect(tx?.type).toBe('WHATSAPP_PURCHASE');
    expect(tx?.amount).toBe(2500);
    expect(tx?.stripeSessionId).toBe('cs_credits_abc');
    expect(tx?.price).toBe(15); // 1500 pence → 15
  });

  it('idempotency: aynı session 2x → kredi tek kez eklenir, tek CreditTransaction', async () => {
    const user = await createUser({ plan: 'PRO' });
    const args = {
      userId: user.id,
      creditType: 'sms',
      creditAmount: 1000,
      sessionId: 'cs_credits_dup',
      eventId: 'evt_credits_dup',
    } as const;

    const first = await postCreditsWebhook(args);
    expect(first.status).toBe(200);
    const second = await postCreditsWebhook(args);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);

    const after = await prisma.user.findUnique({ where: { id: user.id } });
    expect(after?.smsCredits).toBe(1000); // 2000 değil

    const txCount = await prisma.creditTransaction.count({ where: { userId: user.id } });
    expect(txCount).toBe(1);

    const evCount = await prisma.webhookEvent.count({ where: { stripeEventId: 'evt_credits_dup' } });
    expect(evCount).toBe(1);
  });
});
