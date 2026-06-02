import express, { Express } from 'express';
import jwt from 'jsonwebtoken';
import billingRouter from '../src/routes/billing';
import plansRouter from '../src/routes/plans';
import creditsRouter from '../src/routes/credits';
import prisma from '../src/lib/prisma';

// Test için minimal Express app — index.ts'i import ETMEZ (BullMQ/Redis worker'ları
// başlamasın). Stripe webhook için raw body parser json'dan önce mount edilir.
export function buildApp(): Express {
  const app = express();
  app.use('/billing/webhook', express.raw({ type: 'application/json' }));
  app.use(express.json());
  app.use('/billing', billingRouter);
  app.use('/plans', plansRouter);
  app.use('/credits', creditsRouter);
  return app;
}

export function makeToken(userId: number): string {
  return jwt.sign({ userId }, process.env['JWT_SECRET'] as string);
}

// Test verisini temizle — FK sırasına dikkat (önce bağımlı tablolar).
export async function resetDb(): Promise<void> {
  await prisma.webhookEvent.deleteMany();
  await prisma.securityLog.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.creditTransaction.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.user.deleteMany();
}

let userSeq = 0;
export async function createUser(overrides: Record<string, unknown> = {}): Promise<{
  id: number;
  email: string;
  plan: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  planExpiresAt: Date | null;
}> {
  userSeq += 1;
  const user = await prisma.user.create({
    data: {
      email: `test${userSeq}_${Date.now()}@example.com`,
      password: 'x',
      plan: 'FREE',
      ...overrides,
    },
    select: {
      id: true,
      email: true,
      plan: true,
      stripeCustomerId: true,
      stripeSubscriptionId: true,
      planExpiresAt: true,
    },
  });
  return user;
}

export { prisma };
