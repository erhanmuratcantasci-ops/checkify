import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import request from 'supertest';

// Stripe API çağrılarını mock'la, ama webhooks (imza üretme/doğrulama) GERÇEK kalsın.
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
    webhooks = real.webhooks; // gerçek constructEvent + generateTestHeaderString
  }
  return { default: MockStripe };
});

import Stripe from 'stripe';
import { buildApp, resetDb, createUser, prisma } from './helpers';

const app = buildApp();
const SECRET = process.env['STRIPE_WEBHOOK_SECRET'] as string;
const signer = new Stripe('sk_test_dummy');

// Bir Stripe event'i imzalayıp /billing/webhook'a POST eder.
function postEvent(event: Record<string, unknown>, opts: { badSig?: boolean; noSig?: boolean } = {}) {
  const payload = JSON.stringify(event);
  const req = request(app).post('/billing/webhook').set('content-type', 'application/json');
  if (!opts.noSig) {
    const sig = opts.badSig
      ? 't=1,v1=deadbeef'
      : signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
    req.set('stripe-signature', sig);
  }
  return req.send(payload);
}

function checkoutEvent(userId: number, plan: string, cycle: string, id = 'evt_checkout_1') {
  return {
    id,
    object: 'event',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        object: 'checkout.session',
        client_reference_id: String(userId),
        customer: 'cus_test_1',
        subscription: 'sub_test_1',
        metadata: { userId: String(userId), plan, billingCycle: cycle },
      },
    },
  };
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
});

describe('POST /billing/webhook — imza doğrulama', () => {
  it('geçerli imza → 200', async () => {
    const user = await createUser();
    const res = await postEvent(checkoutEvent(user.id, 'PRO', 'monthly'));
    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);
  });

  it('geçersiz imza → 400', async () => {
    const user = await createUser();
    const res = await postEvent(checkoutEvent(user.id, 'PRO', 'monthly'), { badSig: true });
    expect(res.status).toBe(400);
  });

  it('eksik imza → 400', async () => {
    const user = await createUser();
    const res = await postEvent(checkoutEvent(user.id, 'PRO', 'monthly'), { noSig: true });
    expect(res.status).toBe(400);
  });
});

describe('checkout.session.completed', () => {
  it("metadata'dan plan + expiry + subscriptionId set eder", async () => {
    const user = await createUser();
    const res = await postEvent(checkoutEvent(user.id, 'PRO', 'monthly'));
    expect(res.status).toBe(200);

    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updated?.plan).toBe('PRO');
    expect(updated?.stripeSubscriptionId).toBe('sub_test_1');
    expect(updated?.stripeCustomerId).toBe('cus_test_1');
    expect(updated?.planExpiresAt).toBeInstanceOf(Date);
    // ~30 gün sonrası
    const days = (updated!.planExpiresAt!.getTime() - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(28);
    expect(days).toBeLessThan(32);
  });
});

describe('customer.subscription.updated', () => {
  it('price ID → plan/cycle/expiry senkronlar', async () => {
    const user = await createUser({ stripeCustomerId: 'cus_test_1', plan: 'FREE' });
    const event = {
      id: 'evt_sub_upd_1',
      object: 'event',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_test_1',
          object: 'subscription',
          customer: 'cus_test_1',
          items: { data: [{ price: { id: 'price_test_pro_yearly' } }] },
        },
      },
    };
    const res = await postEvent(event);
    expect(res.status).toBe(200);

    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updated?.plan).toBe('PRO');
    expect(updated?.billingCycle).toBe('yearly');
    expect(updated?.stripeSubscriptionId).toBe('sub_test_1');
    const days = (updated!.planExpiresAt!.getTime() - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(360);
  });
});

describe('customer.subscription.deleted', () => {
  it("plan'ı FREE'ye düşürür, subscriptionId temizler", async () => {
    const user = await createUser({
      stripeCustomerId: 'cus_test_1',
      stripeSubscriptionId: 'sub_test_1',
      plan: 'PRO',
    });
    const event = {
      id: 'evt_sub_del_1',
      object: 'event',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_test_1', object: 'subscription', customer: 'cus_test_1' } },
    };
    const res = await postEvent(event);
    expect(res.status).toBe(200);

    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updated?.plan).toBe('FREE');
    expect(updated?.stripeSubscriptionId).toBeNull();
    expect(updated?.planExpiresAt).toBeNull();
  });
});

describe('invoice.payment_failed', () => {
  it("plan'ı DÜŞÜRMEZ, sadece SecurityLog yazar", async () => {
    const user = await createUser({ stripeCustomerId: 'cus_test_1', plan: 'PRO' });
    const event = {
      id: 'evt_inv_fail_1',
      object: 'event',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_test_1', object: 'invoice', customer: 'cus_test_1', amount_due: 2900 } },
    };
    const res = await postEvent(event);
    expect(res.status).toBe(200);

    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updated?.plan).toBe('PRO'); // DEĞİŞMEDİ

    const logs = await prisma.securityLog.findMany({ where: { endpoint: '/billing/webhook' } });
    expect(logs.length).toBe(1);
    expect(logs[0]!.reason).toContain('invoice.payment_failed');
  });
});

describe('invoice.paid', () => {
  it('200 döner ve WebhookEvent kaydeder', async () => {
    await createUser({ stripeCustomerId: 'cus_test_1', plan: 'PRO' });
    const event = {
      id: 'evt_inv_paid_1',
      object: 'event',
      type: 'invoice.paid',
      data: { object: { id: 'in_test_2', object: 'invoice', customer: 'cus_test_1', amount_paid: 2900 } },
    };
    const res = await postEvent(event);
    expect(res.status).toBe(200);
    const ev = await prisma.webhookEvent.findUnique({ where: { stripeEventId: 'evt_inv_paid_1' } });
    expect(ev?.type).toBe('invoice.paid');
  });
});

describe('idempotency', () => {
  it('aynı event iki kez → ikincisi skip, tek WebhookEvent, side-effect tekrar yok', async () => {
    const user = await createUser();
    const event = checkoutEvent(user.id, 'PRO', 'monthly', 'evt_dup_1');

    const first = await postEvent(event);
    expect(first.status).toBe(200);
    expect(first.body.duplicate).toBeUndefined();

    // plan'ı elle değiştir; ikinci (duplicate) event bunu EZMEMELI.
    await prisma.user.update({ where: { id: user.id }, data: { plan: 'STARTER' } });

    const second = await postEvent(event);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);

    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updated?.plan).toBe('STARTER'); // side-effect tekrarlanmadı

    const count = await prisma.webhookEvent.count({ where: { stripeEventId: 'evt_dup_1' } });
    expect(count).toBe(1);
  });
});
