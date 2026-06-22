import { Router, Response } from 'express';
import prisma from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { PLANS, PlanType } from '../lib/plans';

const router = Router();

// GET /plans — tüm planları listele
router.get('/', async (_req, res: Response): Promise<void> => {
  res.json({ plans: PLANS });
});

// GET /plans/current — kullanıcının aktif planı
router.get('/current', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { plan: true, planExpiresAt: true, billingCycle: true },
  });

  if (!user) { res.status(404).json({ error: 'Kullanıcı bulunamadı' }); return; }

  res.json({
    plan: user.plan,
    planExpiresAt: user.planExpiresAt,
    billingCycle: user.billingCycle,
    config: PLANS[user.plan as PlanType],
  });
});

// POST /plans/upgrade — DEPRECATED (410 Gone).
// Eskiden planı bedava + anında değiştiriyordu. Artık plan değişimi Stripe üzerinden
// yapılır (Stripe customer + checkout session yan etkileri var). Eski endpoint'i
// sessizce /billing/checkout'a proxy'lemek iki ayrı kod yolu bırakırdı; bunun yerine
// net 410 dönüp client'ı yeni endpoint'e yönlendiriyoruz. Frontend zaten
// POST /billing/checkout çağırıyor.
router.post('/upgrade', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  res.status(410).json({
    error: 'Bu uç nokta kaldırıldı. Plan yükseltme artık Stripe Checkout üzerinden yapılır.',
    endpoint: 'POST /billing/checkout',
  });
});

export default router;
