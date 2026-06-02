import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'crypto';
import shopifyRouter from '../src/routes/shopify';
import { resetDb, createUser, prisma } from './helpers';

const app = express();
app.use(express.json());
app.use('/shopify', shopifyRouter);

const API_SECRET = process.env['SHOPIFY_API_SECRET'] as string;

// Shopify OAuth callback query'si için geçerli hmac üret (hmac hariç, key'e göre sıralı).
function signedCallbackQuery(params: Record<string, string>): string {
  const base = Object.entries(params)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const hmac = crypto.createHmac('sha256', API_SECRET).update(base).digest('hex');
  const usp = new URLSearchParams({ ...params, hmac });
  return usp.toString();
}

function stateFor(userId: number): string {
  return Buffer.from(JSON.stringify({ userId })).toString('base64url');
}

// Shopify'a giden 3 fetch çağrısını (token exchange, shop.json, webhook kaydı) mock'la.
function mockShopifyFetch(shopId = 99887766) {
  return vi.fn(async (url: string | URL) => {
    const u = String(url);
    if (u.includes('/admin/oauth/access_token')) {
      return { json: async () => ({ access_token: 'shpat_test_token' }) } as Response;
    }
    if (u.includes('/shop.json')) {
      return { json: async () => ({ shop: { name: 'Test Shop', id: shopId } }) } as Response;
    }
    if (u.includes('/webhooks.json')) {
      return { json: async () => ({ webhook: { id: 1 } }) } as Response;
    }
    return { json: async () => ({}) } as Response;
  });
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /shopify/callback — Faz A (billingSource + shopifyShopGid)', () => {
  it('yeni install: User.billingSource=SHOPIFY ve Shop.shopifyShopGid set edilir', async () => {
    const user = await createUser({ plan: 'PRO' }); // başlangıçta default STRIPE
    expect(user).toBeTruthy();
    vi.stubGlobal('fetch', mockShopifyFetch(123456789));

    const q = signedCallbackQuery({
      code: 'oauth_code',
      shop: 'teststore.myshopify.com',
      state: stateFor(user.id),
    });
    const res = await request(app).get(`/shopify/callback?${q}`);
    expect(res.status).toBe(302); // başarı → dashboard'a redirect

    const updatedUser = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updatedUser?.billingSource).toBe('SHOPIFY');

    const shop = await prisma.shop.findFirst({ where: { shopDomain: 'teststore.myshopify.com' } });
    expect(shop?.shopifyShopGid).toBe('gid://shopify/Shop/123456789');
    expect(shop?.accessToken).toBe('shpat_test_token');
  });

  it('geçersiz hmac → 401, DB değişmez', async () => {
    const user = await createUser({ plan: 'PRO' });
    vi.stubGlobal('fetch', mockShopifyFetch());

    const res = await request(app).get(
      `/shopify/callback?code=x&shop=teststore.myshopify.com&state=${stateFor(user.id)}&hmac=deadbeef`,
    );
    expect(res.status).toBe(401);

    const updatedUser = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updatedUser?.billingSource).toBe('STRIPE'); // dokunulmadı
  });

  it('EDGE GUARD: aktif Stripe aboneli user OAuth → billingSource STRIPE KALIR', async () => {
    const user = await createUser({ plan: 'PRO', stripeSubscriptionId: 'sub_live_123' });
    vi.stubGlobal('fetch', mockShopifyFetch(424242));

    const q = signedCallbackQuery({
      code: 'oauth_code',
      shop: 'stripe-cust.myshopify.com',
      state: stateFor(user.id),
    });
    const res = await request(app).get(`/shopify/callback?${q}`);
    expect(res.status).toBe(302);

    const updatedUser = await prisma.user.findUnique({ where: { id: user.id } });
    expect(updatedUser?.billingSource).toBe('STRIPE'); // korundu — billing terk edilmedi
    // Shop yine de bağlanır (gid yazılır), sadece billing kaynağı değişmez
    const shop = await prisma.shop.findFirst({ where: { shopDomain: 'stripe-cust.myshopify.com' } });
    expect(shop?.shopifyShopGid).toBe('gid://shopify/Shop/424242');
  });

  it('reinstall idempotent: shopifyShopGid aynı değerle güvenli yazılır', async () => {
    const user = await createUser({ plan: 'PRO' });
    vi.stubGlobal('fetch', mockShopifyFetch(555));

    const q = signedCallbackQuery({
      code: 'c1',
      shop: 'reinstall.myshopify.com',
      state: stateFor(user.id),
    });
    await request(app).get(`/shopify/callback?${q}`);
    const q2 = signedCallbackQuery({
      code: 'c2',
      shop: 'reinstall.myshopify.com',
      state: stateFor(user.id),
    });
    const res2 = await request(app).get(`/shopify/callback?${q2}`);
    expect(res2.status).toBe(302);

    const shops = await prisma.shop.findMany({ where: { shopDomain: 'reinstall.myshopify.com' } });
    expect(shops.length).toBe(1); // upsert — tek kayıt
    expect(shops[0]?.shopifyShopGid).toBe('gid://shopify/Shop/555');
  });
});
