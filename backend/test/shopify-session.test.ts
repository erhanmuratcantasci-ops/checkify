import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { shopifySessionToken } from '../src/middleware/shopifySessionToken';
import shopifySessionRouter from '../src/routes/shopifySession';
import { resetDb, createUser, prisma } from './helpers';

// index.ts'teki mount sırasının aynısı.
const app = express();
app.use(express.json());
app.use('/shopify-session', shopifySessionToken, shopifySessionRouter);

const API_KEY = process.env['SHOPIFY_API_KEY'] as string;
const API_SECRET = process.env['SHOPIFY_API_SECRET'] as string;
const SHOP_DOMAIN = 'sess-store.myshopify.com';

// Geçerli Shopify session token üret (HS256, api secret ile imzalı).
function sessionToken(opts: { aud?: string; expiresInSec?: number; dest?: string } = {}): string {
  const dest = opts.dest ?? `https://${SHOP_DOMAIN}`;
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: `${dest}/admin`,
    dest,
    aud: opts.aud ?? API_KEY,
    sub: '1',
    exp: now + (opts.expiresInSec ?? 60),
    nbf: now - 5,
    iat: now - 5,
    jti: 'jti_test',
  };
  return jwt.sign(payload, API_SECRET, { algorithm: 'HS256' });
}

async function seedShopWithOrders(): Promise<{ shopId: number }> {
  const user = await createUser({ plan: 'PRO' });
  const shop = await prisma.shop.create({
    data: { name: 'Sess Store', shopDomain: SHOP_DOMAIN, accessToken: 'shpat_x', userId: user.id },
  });
  await prisma.order.createMany({
    data: [
      { customerName: 'Ayşe Y.', customerPhone: '+905551112233', total: 549, status: 'CONFIRMED', shopId: shop.id },
      { customerName: 'Mehmet D.', customerPhone: '+905554445566', total: 1240, status: 'PENDING', shopId: shop.id },
      { customerName: 'Zeynep A.', customerPhone: '+905557778899', total: 320, status: 'CANCELLED', shopId: shop.id },
    ],
  });
  return { shopId: shop.id };
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
});

describe('GET /shopify-session/embedded/summary', () => {
  it('geçerli session token → 200 + doğru şekil (metrics + orders)', async () => {
    await seedShopWithOrders();
    const res = await request(app)
      .get('/shopify-session/embedded/summary')
      .set('Authorization', `Bearer ${sessionToken()}`);

    expect(res.status).toBe(200);
    // şekil: metrics[] (label/value), orders[] (id/customer/phone/total/status/tone/time), ordersLast24h
    expect(Array.isArray(res.body.metrics)).toBe(true);
    expect(res.body.metrics).toHaveLength(4);
    expect(res.body.metrics[0]).toHaveProperty('label');
    expect(res.body.metrics[0]).toHaveProperty('value');
    expect(Array.isArray(res.body.orders)).toBe(true);
    expect(res.body.orders).toHaveLength(3);
    const o = res.body.orders[0];
    expect(o).toHaveProperty('id');
    expect(o).toHaveProperty('customer');
    expect(o).toHaveProperty('phone');
    expect(o).toHaveProperty('total');
    expect(o).toHaveProperty('status');
    expect(o).toHaveProperty('tone');
    expect(o).toHaveProperty('time');
    expect(typeof res.body.ordersLast24h).toBe('number');
    // telefon maskelenmiş (ham numara sızmıyor)
    expect(o.phone).not.toContain('5551112233');
  });

  it('aud yanlış → 401', async () => {
    await seedShopWithOrders();
    const res = await request(app)
      .get('/shopify-session/embedded/summary')
      .set('Authorization', `Bearer ${sessionToken({ aud: 'wrong_api_key' })}`);
    expect(res.status).toBe(401);
  });

  it('expired token → 401', async () => {
    await seedShopWithOrders();
    const res = await request(app)
      .get('/shopify-session/embedded/summary')
      .set('Authorization', `Bearer ${sessionToken({ expiresInSec: -120 })}`);
    expect(res.status).toBe(401);
  });

  it('eksik token → 401', async () => {
    const res = await request(app).get('/shopify-session/embedded/summary');
    expect(res.status).toBe(401);
  });

  it('token geçerli ama shop Chekkify\'a bağlı değil → 404', async () => {
    // shop seed edilmedi → dest'teki shopDomain DB'de yok
    const res = await request(app)
      .get('/shopify-session/embedded/summary')
      .set('Authorization', `Bearer ${sessionToken()}`);
    expect(res.status).toBe(404);
  });
});

describe('GET /shopify-session/billing/status', () => {
  it('geçerli token → 200 + { plan, status, planHandle } şekli', async () => {
    await seedShopWithOrders(); // user default STRIPE (plan PRO) → getEffectivePlan ağ çağırmaz
    const res = await request(app)
      .get('/shopify-session/billing/status')
      .set('Authorization', `Bearer ${sessionToken()}`);
    expect(res.status).toBe(200);
    expect(res.body.plan).toBe('PRO');
    expect(res.body).toHaveProperty('status');
    expect(res.body).toHaveProperty('planHandle');
  });
});

describe('POST /shopify-session/billing/select', () => {
  it('geçerli token → doğru Shopify hosted pricing_plans URL\'i', async () => {
    await seedShopWithOrders();
    const res = await request(app)
      .post('/shopify-session/billing/select')
      .set('Authorization', `Bearer ${sessionToken()}`);
    expect(res.status).toBe(200);
    // storeHandle = sess-store (.myshopify.com soyuldu), APP_HANDLE = chekkify-test
    expect(res.body.url).toBe('https://admin.shopify.com/store/sess-store/charges/chekkify-test/pricing_plans');
  });

  it('auth yok → 401', async () => {
    const res = await request(app).post('/shopify-session/billing/select');
    expect(res.status).toBe(401);
  });
});
