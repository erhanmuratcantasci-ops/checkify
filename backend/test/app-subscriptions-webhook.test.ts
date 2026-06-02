import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'crypto';

// webhook.ts ağır bağımlılıkları (Redis/Worker) import'ta tetiklemesin.
vi.mock('../src/lib/queue', () => ({
  smsQueue: { add: vi.fn() },
  enqueueFraudScoring: vi.fn(),
  enqueueSheetsExport: vi.fn(),
}));
vi.mock('../src/workers/cartRecoveryWorker', () => ({ matchAbandonedCart: vi.fn() }));

const mocks = vi.hoisted(() => ({ refreshShopifySubscription: vi.fn() }));
vi.mock('../src/lib/shopifyBilling', () => ({ refreshShopifySubscription: mocks.refreshShopifySubscription }));

import webhookRouter from '../src/routes/webhook';
import { resetDb, createUser, prisma } from './helpers';

const SECRET = process.env['SHOPIFY_WEBHOOK_SECRET'] as string;
const SHOP_DOMAIN = 'subs-store.myshopify.com';

const app = express();
app.use('/webhook', express.raw({ type: 'application/json' }));
app.use('/webhook', webhookRouter);

function hmac(body: string): string {
  return crypto.createHmac('sha256', SECRET).update(Buffer.from(body)).digest('base64');
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
});

describe('POST /webhook/app_subscriptions/update', () => {
  it('geçerli HMAC → 200 + refreshShopifySubscription(owner userId) çağrılır', async () => {
    const user = await createUser({ billingSource: 'SHOPIFY' });
    await prisma.shop.create({ data: { name: 'S', shopDomain: SHOP_DOMAIN, userId: user.id } });

    const body = JSON.stringify({ app_subscription: { status: 'ACTIVE' } });
    const res = await request(app)
      .post('/webhook/app_subscriptions/update')
      .set('content-type', 'application/json')
      .set('x-shopify-hmac-sha256', hmac(body))
      .set('x-shopify-shop-domain', SHOP_DOMAIN)
      .send(body);

    expect(res.status).toBe(200);
    // handler res'i hemen döner, refresh await sonrası → vi.waitFor ile bekle
    await vi.waitFor(() => expect(mocks.refreshShopifySubscription).toHaveBeenCalledWith(user.id));
  });

  it('geçersiz HMAC → 401, refresh çağrılmaz', async () => {
    const user = await createUser({ billingSource: 'SHOPIFY' });
    await prisma.shop.create({ data: { name: 'S', shopDomain: SHOP_DOMAIN, userId: user.id } });

    const body = JSON.stringify({ app_subscription: { status: 'CANCELLED' } });
    const res = await request(app)
      .post('/webhook/app_subscriptions/update')
      .set('content-type', 'application/json')
      .set('x-shopify-hmac-sha256', 'invalid')
      .set('x-shopify-shop-domain', SHOP_DOMAIN)
      .send(body);

    expect(res.status).toBe(401);
    expect(mocks.refreshShopifySubscription).not.toHaveBeenCalled();
  });
});
