import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import {
  getActiveSubscription,
  planTypeFromHandle,
  refreshShopifySubscription,
  getEffectivePlan,
} from '../src/lib/shopifyBilling';
import { resetDb, createUser, prisma } from './helpers';

// Partner API yanıtı (test başına ayarlanabilir) + fetch çağrı sayacı.
let partnerSub: Record<string, unknown> | null;
let partnerOk = true;
let fetchCount = 0;

function installFetchMock() {
  fetchCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('partners.shopify.com')) {
        fetchCount += 1;
        if (!partnerOk) return { ok: false, status: 503, json: async () => ({}) } as Response;
        return { ok: true, status: 200, json: async () => ({ data: { activeSubscription: partnerSub } }) } as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }),
  );
}

async function makeShopifyUser(cache?: { status?: string; handle?: string; checkedAt?: Date }) {
  const user = await createUser({
    billingSource: 'SHOPIFY',
    plan: 'FREE',
    shopifySubscriptionStatus: cache?.status ?? null,
    shopifyPlanHandle: cache?.handle ?? null,
    shopifyPlanCheckedAt: cache?.checkedAt ?? null,
  });
  await prisma.shop.create({
    data: { name: 'S', shopDomain: `s${user.id}.myshopify.com`, userId: user.id, shopifyShopGid: 'gid://shopify/Shop/1' },
  });
  return user;
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
  partnerSub = { status: 'ACTIVE', name: 'Pro', items: [{ handle: 'pro' }], currentBillingCycle: { endTime: '2026-07-01T00:00:00Z' } };
  partnerOk = true;
  installFetchMock();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('planTypeFromHandle', () => {
  it('bilinen handle → PlanType (case-insensitive)', () => {
    expect(planTypeFromHandle('pro')).toBe('PRO');
    expect(planTypeFromHandle('PRO')).toBe('PRO');
    expect(planTypeFromHandle('business')).toBe('BUSINESS');
  });
  it('bilinmeyen / null → FREE', () => {
    expect(planTypeFromHandle('enterprise')).toBe('FREE');
    expect(planTypeFromHandle(null)).toBe('FREE');
  });
});

describe('getActiveSubscription', () => {
  it('Partner API yanıtını parse eder', async () => {
    const sub = await getActiveSubscription('gid://shopify/Shop/1');
    expect(sub?.status).toBe('ACTIVE');
    expect(sub?.planHandle).toBe('pro');
    expect(sub?.currentPeriodEnd).toBe('2026-07-01T00:00:00Z');
  });
  it('abonelik yoksa null', async () => {
    partnerSub = null;
    expect(await getActiveSubscription('gid://shopify/Shop/1')).toBeNull();
  });
  it('5xx → throw', async () => {
    partnerOk = false;
    await expect(getActiveSubscription('gid://shopify/Shop/1')).rejects.toThrow();
  });
});

describe('refreshShopifySubscription', () => {
  it('cache alanlarını yazar', async () => {
    const user = await makeShopifyUser();
    await refreshShopifySubscription(user.id);
    const u = await prisma.user.findUnique({ where: { id: user.id } });
    expect(u?.shopifyPlanHandle).toBe('pro');
    expect(u?.shopifySubscriptionStatus).toBe('ACTIVE');
    expect(u?.shopifyPlanCheckedAt).toBeInstanceOf(Date);
  });
});

describe('getEffectivePlan', () => {
  it('STRIPE → User.plan, Partner API çağrılmaz', async () => {
    const user = await createUser({ billingSource: 'STRIPE', plan: 'PRO' });
    const plan = await getEffectivePlan(user.id);
    expect(plan).toBe('PRO');
    expect(fetchCount).toBe(0);
  });

  it('SHOPIFY ACTIVE (cache yok/bayat) → refresh → doğru plan', async () => {
    const user = await makeShopifyUser(); // cache yok → stale
    const plan = await getEffectivePlan(user.id);
    expect(plan).toBe('PRO');
    expect(fetchCount).toBe(1);
  });

  it('SHOPIFY CANCELLED → FREE', async () => {
    partnerSub = { status: 'CANCELLED', items: [{ handle: 'pro' }] };
    const user = await makeShopifyUser();
    expect(await getEffectivePlan(user.id)).toBe('FREE');
  });

  it('SHOPIFY cache TAZE → Partner API çağrılmaz', async () => {
    const user = await makeShopifyUser({ status: 'ACTIVE', handle: 'business', checkedAt: new Date() });
    const plan = await getEffectivePlan(user.id);
    expect(plan).toBe('BUSINESS');
    expect(fetchCount).toBe(0); // taze cache → refresh yok
  });

  it('refresh hata verirse son cache ile devam (sertçe kapatmaz)', async () => {
    // bayat cache: ACTIVE/pro ama checkedAt eski → refresh denenir, Partner 5xx → eski cache
    const old = new Date(Date.now() - 60 * 60 * 1000);
    const user = await makeShopifyUser({ status: 'ACTIVE', handle: 'pro', checkedAt: old });
    partnerOk = false; // refresh throw
    const plan = await getEffectivePlan(user.id);
    expect(fetchCount).toBe(1); // denedi
    expect(plan).toBe('PRO'); // son bilinen cache ile devam
  });
});
