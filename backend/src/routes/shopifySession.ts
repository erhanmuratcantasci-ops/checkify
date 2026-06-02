import { Router, Response } from 'express';
import prisma from '../lib/prisma';
import { ShopifySessionRequest } from '../middleware/shopifySessionToken';
import { getEffectivePlan } from '../lib/shopifyBilling';

// /shopify-session/* — embedded app (App Bridge session token) için.
// shopifySessionToken middleware index.ts'te app seviyesinde mount edilir ve
// req.shopifySession'ı (shopDomain, shopId, userId, accessToken) iliştirir.
const router = Router();

const STATUS_MAP: Record<string, { label: string; tone: 'success' | 'warning' | 'info' | 'critical' }> = {
  CONFIRMED: { label: 'Onaylandı', tone: 'success' },
  DELIVERED: { label: 'Teslim edildi', tone: 'success' },
  PENDING: { label: 'Bekliyor', tone: 'warning' },
  PREPARING: { label: 'Hazırlanıyor', tone: 'info' },
  SHIPPED: { label: 'Kargoda', tone: 'info' },
  CANCELLED: { label: 'İptal', tone: 'critical' },
  BLOCKED: { label: 'Engellendi', tone: 'critical' },
};

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return phone;
  return `•••• ${digits.slice(-4)}`;
}

function relativeTime(date: Date): string {
  const diffMs = Date.now() - date.getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return 'az önce';
  if (min < 60) return `${min} dk önce`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} saat önce`;
  const days = Math.floor(hours / 24);
  return `${days} gün önce`;
}

function tl(value: number): string {
  return `₺ ${value.toLocaleString('tr-TR')}`;
}

// GET /shopify-session/embedded/summary
// embedded/page.tsx'teki mock'un gerçek karşılığı — aynı şekil (metrics + orders).
router.get('/embedded/summary', async (req: ShopifySessionRequest, res: Response): Promise<void> => {
  const session = req.shopifySession;
  if (!session) {
    res.status(401).json({ error: 'Session yok' });
    return;
  }
  const shopId = session.shopId;

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const [todayOrders, statusGroups, totalCount, recent, ordersLast24h] = await Promise.all([
    prisma.order.findMany({ where: { shopId, createdAt: { gte: startOfToday } }, select: { total: true } }),
    prisma.order.groupBy({ by: ['status'], where: { shopId }, _count: true }),
    prisma.order.count({ where: { shopId } }),
    prisma.order.findMany({
      where: { shopId },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { id: true, customerName: true, customerPhone: true, total: true, status: true, createdAt: true },
    }),
    prisma.order.count({ where: { shopId, createdAt: { gte: since24h } } }),
  ]);

  const countByStatus = (s: string): number =>
    statusGroups.find((g) => g.status === s)?._count ?? 0;

  const todayRevenue = todayOrders.reduce((sum, o) => sum + o.total, 0);
  const confirmed = countByStatus('CONFIRMED') + countByStatus('DELIVERED');
  const pending = countByStatus('PENDING');
  const cancelled = countByStatus('CANCELLED');
  const pct = (n: number): number => (totalCount > 0 ? Math.round((n / totalCount) * 100) : 0);

  const metrics = [
    { label: 'Bugünkü ciro', value: tl(todayRevenue), hint: `${todayOrders.length} sipariş` },
    { label: 'Onaylanan', value: String(confirmed), hint: `%${pct(confirmed)} onay oranı` },
    { label: 'Bekleyen onay', value: String(pending) },
    { label: 'İptal oranı', value: `%${pct(cancelled)}` },
  ];

  const orders = recent.map((o) => {
    const mapped = STATUS_MAP[o.status] ?? { label: o.status, tone: 'info' as const };
    return {
      id: o.id,
      customer: o.customerName,
      phone: maskPhone(o.customerPhone),
      total: tl(o.total),
      status: mapped.label,
      tone: mapped.tone,
      time: relativeTime(o.createdAt),
    };
  });

  res.json({ metrics, orders, ordersLast24h });
});

// GET /shopify-session/billing/status — embedded'da mevcut planı göster.
router.get('/billing/status', async (req: ShopifySessionRequest, res: Response): Promise<void> => {
  const session = req.shopifySession;
  if (!session) {
    res.status(401).json({ error: 'Session yok' });
    return;
  }
  const plan = await getEffectivePlan(session.userId);
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { shopifySubscriptionStatus: true, shopifyPlanHandle: true },
  });
  res.json({
    plan,
    status: user?.shopifySubscriptionStatus ?? null,
    planHandle: user?.shopifyPlanHandle ?? null,
  });
});

// POST /shopify-session/billing/select — Shopify hosted plan seçim sayfası URL'i.
// Embedded içinden Stripe/harici ödemeye yönlendirilemez (kural); billing Shopify'da.
router.post('/billing/select', async (req: ShopifySessionRequest, res: Response): Promise<void> => {
  const session = req.shopifySession;
  if (!session) {
    res.status(401).json({ error: 'Session yok' });
    return;
  }
  const appHandle = process.env['SHOPIFY_APP_HANDLE'] || '';
  if (!appHandle) {
    res.status(500).json({ error: 'SHOPIFY_APP_HANDLE yapılandırılmamış' });
    return;
  }
  // xxx.myshopify.com → xxx
  const storeHandle = session.shopDomain.replace(/\.myshopify\.com$/, '');
  const url = `https://admin.shopify.com/store/${storeHandle}/charges/${appHandle}/pricing_plans`;
  res.json({ url });
});

export default router;
