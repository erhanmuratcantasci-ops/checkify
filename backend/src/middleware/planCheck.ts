import { Response, NextFunction } from 'express';
import prisma from '../lib/prisma';
import { AuthRequest } from './auth';
import { hasFeature, isShopLimitReached } from '../lib/plans';
import { getEffectivePlan } from '../lib/shopifyBilling';

// Efektif plan tek kaynaktan: STRIPE → User.plan; SHOPIFY → Partner API cache (Faz D).
export function requireFeature(feature: string) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const plan = await getEffectivePlan(req.userId);

    if (!hasFeature(plan, feature)) {
      res.status(403).json({
        error: 'Bu özellik planınızda mevcut değil',
        upgrade: true,
        requiredFeature: feature,
      });
      return;
    }

    next();
  };
}

export async function requireShopSlot(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: req.userId },
    select: { _count: { select: { shops: true } } },
  });

  if (!user) {
    res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    return;
  }

  const plan = await getEffectivePlan(req.userId);
  if (isShopLimitReached(plan, user._count.shops)) {
    res.status(403).json({
      error: 'Mağaza limitine ulaştınız',
      upgrade: true,
      currentCount: user._count.shops,
    });
    return;
  }

  next();
}
