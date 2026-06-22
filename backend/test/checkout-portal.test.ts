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
    webhooks = real.webhooks;
  }
  return { default: MockStripe };
});

import { buildApp, makeToken, resetDb, createUser, prisma } from './helpers';

const app = buildApp();

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
  mocks.createCustomer.mockResolvedValue({ id: 'cus_test_new' });
  mocks.createCheckout.mockResolvedValue({ id: 'cs_test_new', url: 'https://checkout.stripe.test/cs_test_new' });
  mocks.createPortal.mockResolvedValue({ url: 'https://portal.stripe.test/bps_test_new' });
});

describe('POST /billing/checkout', () => {
  it('customer yoksa oluşturur + User\'a kaydeder, {url} döner', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/billing/checkout')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ plan: 'PRO', billingCycle: 'monthly' });

    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://checkout.stripe.test/cs_test_new');
    expect(mocks.createCustomer).toHaveBeenCalledTimes(1);

    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updated?.stripeCustomerId).toBe('cus_test_new');

    expect(mocks.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'subscription',
        customer: 'cus_test_new',
        line_items: [{ price: 'price_test_pro_monthly', quantity: 1 }],
        client_reference_id: String(user.id),
        metadata: expect.objectContaining({ userId: String(user.id), plan: 'PRO', billingCycle: 'monthly' }),
      }),
    );
  });

  it('customer varsa yeniden oluşturmaz', async () => {
    const user = await createUser({ stripeCustomerId: 'cus_existing' });
    const res = await request(app)
      .post('/billing/checkout')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ plan: 'STARTER', billingCycle: 'yearly' });

    expect(res.status).toBe(200);
    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(mocks.createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_existing', line_items: [{ price: 'price_test_starter_yearly', quantity: 1 }] }),
    );
  });

  it('geçersiz plan → 400', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/billing/checkout')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ plan: 'ENTERPRISE', billingCycle: 'monthly' });
    expect(res.status).toBe(400);
  });

  it('FREE plan checkout edilemez → 400', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/billing/checkout')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ plan: 'FREE', billingCycle: 'monthly' });
    expect(res.status).toBe(400);
  });

  it('auth yok → 401', async () => {
    const res = await request(app).post('/billing/checkout').send({ plan: 'PRO' });
    expect(res.status).toBe(401);
  });
});

describe('POST /billing/portal', () => {
  it('customer olana {url} döner', async () => {
    const user = await createUser({ stripeCustomerId: 'cus_existing' });
    const res = await request(app)
      .post('/billing/portal')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send();

    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://portal.stripe.test/bps_test_new');
    expect(mocks.createPortal).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_existing', return_url: expect.stringContaining('/pricing') }),
    );
  });

  it('customer olmayan user → 400', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/billing/portal')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send();
    expect(res.status).toBe(400);
    expect(mocks.createPortal).not.toHaveBeenCalled();
  });

  it('auth yok → 401', async () => {
    const res = await request(app).post('/billing/portal').send();
    expect(res.status).toBe(401);
  });
});

describe('POST /plans/upgrade (deprecated)', () => {
  it('410 Gone döner ve yeni endpoint\'i işaret eder', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/plans/upgrade')
      .set('Authorization', `Bearer ${makeToken(user.id)}`)
      .send({ plan: 'PRO', billingCycle: 'monthly' });
    expect(res.status).toBe(410);
    expect(res.body.endpoint).toBe('POST /billing/checkout');

    // Plan DEĞİŞMEDİ (eski bedava-yükseltme davranışı kalkmış olmalı).
    const updated = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updated?.plan).toBe('FREE');
  });
});
