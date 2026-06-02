import prisma from './prisma';
import { PlanType } from './plans';

// Shopify Partner API — abonelik durumu (activeSubscription).
// Auth: X-Shopify-Access-Token (org-level partner token) — App Events JWT'siyle KARIŞTIRMA.

const TTL_MS = 15 * 60 * 1000; // cache 15dk

// Shopify plan handle → Chekkify PlanType. Handle'lar Partner Dashboard'da tanımlı.
export const PLAN_HANDLE_MAP: Record<string, PlanType> = {
  free: 'FREE',
  starter: 'STARTER',
  pro: 'PRO',
  business: 'BUSINESS',
};

export function planTypeFromHandle(handle: string | null | undefined): PlanType {
  if (!handle) return 'FREE';
  const mapped = PLAN_HANDLE_MAP[handle.toLowerCase()];
  if (!mapped) {
    console.warn(`[shopify-billing] bilinmeyen plan handle: "${handle}" → FREE`);
    return 'FREE';
  }
  return mapped;
}

export interface ActiveSubscription {
  status: string; // 'ACTIVE' | 'CANCELLED' | 'FROZEN' | 'EXPIRED' | ...
  name: string | null;
  planHandle: string | null;
  currentPeriodEnd: string | null;
}

// Partner API'ye sorgu. Ağ/5xx/GraphQL hatasında throw — çağıran fallback'i yönetir.
export async function getActiveSubscription(shopGid: string): Promise<ActiveSubscription | null> {
  const orgId = process.env['SHOPIFY_PARTNER_ORG_ID'] || '';
  const token = process.env['SHOPIFY_PARTNER_API_TOKEN'] || '';
  const appId = process.env['SHOPIFY_APP_GID'] || '';
  const version = process.env['SHOPIFY_PARTNER_API_VERSION'] || '2026-04';
  const url = `https://partners.shopify.com/${orgId}/api/${version}/graphql.json`;

  const query =
    'query($appId: ID!, $shopId: ID!) { activeSubscription(appId: $appId, shopId: $shopId) ' +
    '{ status name items { handle } currentBillingCycle { endTime } } }';

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables: { appId, shopId: shopGid } }),
  });
  if (!res.ok) throw new Error(`Partner API HTTP ${res.status}`);

  const json = (await res.json()) as {
    data?: {
      activeSubscription?: {
        status: string;
        name?: string;
        items?: { handle?: string }[];
        currentBillingCycle?: { endTime?: string };
      } | null;
    };
    errors?: unknown;
  };
  if (json.errors) throw new Error(`Partner API errors: ${JSON.stringify(json.errors)}`);

  const sub = json.data?.activeSubscription;
  if (!sub) return null;
  return {
    status: sub.status,
    name: sub.name ?? null,
    planHandle: sub.items?.[0]?.handle ?? null,
    currentPeriodEnd: sub.currentBillingCycle?.endTime ?? null,
  };
}

// User'ın Shopify abonelik durumunu Partner API'den çekip cache'e yazar.
// getActiveSubscription throw ederse bu da throw eder (çağıran best-effort yönetir).
export async function refreshShopifySubscription(userId: number): Promise<void> {
  const shop = await prisma.shop.findFirst({
    where: { userId, shopifyShopGid: { not: null } },
    select: { shopifyShopGid: true },
  });
  if (!shop?.shopifyShopGid) {
    // gid yok → durum bilinemez; sadece checkedAt güncelle (status NONE).
    await prisma.user.update({
      where: { id: userId },
      data: { shopifySubscriptionStatus: 'NONE', shopifyPlanCheckedAt: new Date() },
    });
    return;
  }

  const sub = await getActiveSubscription(shop.shopifyShopGid);
  await prisma.user.update({
    where: { id: userId },
    data: {
      shopifyPlanHandle: sub?.planHandle ?? null,
      shopifySubscriptionStatus: sub?.status ?? 'NONE',
      shopifyPlanCheckedAt: new Date(),
    },
  });
}

// Efektif plan: STRIPE → User.plan (mevcut akış). SHOPIFY → cache'lenen abonelik
// (bayatsa best-effort refresh); status ACTIVE değilse FREE.
export async function getEffectivePlan(userId: number | undefined): Promise<PlanType> {
  if (!userId) return 'FREE';

  let user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      plan: true,
      billingSource: true,
      shopifyPlanHandle: true,
      shopifySubscriptionStatus: true,
      shopifyPlanCheckedAt: true,
    },
  });
  if (!user) return 'FREE';
  if (user.billingSource !== 'SHOPIFY') return user.plan; // STRIPE — AYNEN

  const stale =
    !user.shopifyPlanCheckedAt || Date.now() - user.shopifyPlanCheckedAt.getTime() > TTL_MS;
  if (stale) {
    try {
      await refreshShopifySubscription(userId);
      const fresh = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          plan: true,
          billingSource: true,
          shopifyPlanHandle: true,
          shopifySubscriptionStatus: true,
          shopifyPlanCheckedAt: true,
        },
      });
      if (fresh) user = fresh;
    } catch (err) {
      // best-effort: gating'i sertçe kapatma, son bilinen cache ile devam.
      console.warn('[shopify-billing] refresh başarısız, son cache ile devam:', err);
    }
  }

  if (user.shopifySubscriptionStatus !== 'ACTIVE') return 'FREE';
  return planTypeFromHandle(user.shopifyPlanHandle);
}
