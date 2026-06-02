export type PlanType = 'FREE' | 'STARTER' | 'PRO' | 'BUSINESS';
export type BillingCycle = 'monthly' | 'yearly';

export interface PlanConfig {
  // GBP placeholder fiyatları — gerçek rakam netleşince güncellenecek (görüntü amaçlı).
  price: number; // aylık
  yearlyPrice: number; // yıllık planın aylık eşdeğeri
  currency: string; // ISO 4217 — şimdilik 'GBP'
  shops: number; // -1 = unlimited
  smsCreditsMonthly: number;
  features: string[];
  label: string;
  // Stripe Price ID'leri env'den okunur. Product/Price'lar KOD tarafından
  // OLUŞTURULMAZ — Stripe Dashboard'da (test mode) elle kurulur, ID'ler env'e yazılır.
  stripePriceIdMonthly: string | null;
  stripePriceIdYearly: string | null;
}

const env = (key: string): string | null => process.env[key] || null;

export const PLANS: Record<PlanType, PlanConfig> = {
  FREE: {
    price: 0,
    yearlyPrice: 0,
    currency: 'GBP',
    shops: 1,
    smsCreditsMonthly: 50,
    features: ['basic_sms'],
    label: 'Ücretsiz',
    stripePriceIdMonthly: null,
    stripePriceIdYearly: null,
  },
  STARTER: {
    price: 9, // GBP placeholder
    yearlyPrice: 7, // GBP placeholder
    currency: 'GBP',
    shops: 3,
    smsCreditsMonthly: 300,
    features: ['basic_sms', 'otp', 'pdf_invoice', 'rate_limit_blocking'],
    label: 'Starter',
    stripePriceIdMonthly: env('STRIPE_PRICE_STARTER_MONTHLY'),
    stripePriceIdYearly: env('STRIPE_PRICE_STARTER_YEARLY'),
  },
  PRO: {
    price: 29, // GBP placeholder
    yearlyPrice: 24, // GBP placeholder
    currency: 'GBP',
    shops: 10,
    smsCreditsMonthly: 1000,
    features: ['basic_sms', 'otp', 'pdf_invoice', 'whatsapp', 'rto', 'blocklist', 'postal_code', 'rate_limit_blocking', 'advanced_blocking'],
    label: 'Pro',
    stripePriceIdMonthly: env('STRIPE_PRICE_PRO_MONTHLY'),
    stripePriceIdYearly: env('STRIPE_PRICE_PRO_YEARLY'),
  },
  BUSINESS: {
    price: 79, // GBP placeholder
    yearlyPrice: 65, // GBP placeholder
    currency: 'GBP',
    shops: -1,
    smsCreditsMonthly: 3000,
    features: ['basic_sms', 'otp', 'pdf_invoice', 'whatsapp', 'rto', 'blocklist', 'postal_code', 'rate_limit_blocking', 'advanced_blocking', 'priority_support'],
    label: 'Business',
    stripePriceIdMonthly: env('STRIPE_PRICE_BUSINESS_MONTHLY'),
    stripePriceIdYearly: env('STRIPE_PRICE_BUSINESS_YEARLY'),
  },
};

export function hasFeature(plan: PlanType, feature: string): boolean {
  return PLANS[plan].features.includes(feature);
}

export function getShopLimit(plan: PlanType): number {
  return PLANS[plan].shops;
}

export function isShopLimitReached(plan: PlanType, currentShopCount: number): boolean {
  const limit = getShopLimit(plan);
  if (limit === -1) return false;
  return currentShopCount >= limit;
}

// Plan + billing cycle → Stripe Price ID (env'den). FREE veya eksik config → null.
export function getStripePriceId(plan: PlanType, billingCycle: BillingCycle): string | null {
  const config = PLANS[plan];
  if (!config) return null;
  return billingCycle === 'yearly' ? config.stripePriceIdYearly : config.stripePriceIdMonthly;
}

// Ters arama: Stripe Price ID → { plan, billingCycle }. Webhook'ta subscription
// item'ından planı çözmek için. Eşleşme yoksa null.
export function getPlanByStripePriceId(
  priceId: string,
): { plan: PlanType; billingCycle: BillingCycle } | null {
  for (const [plan, config] of Object.entries(PLANS) as [PlanType, PlanConfig][]) {
    if (config.stripePriceIdMonthly && config.stripePriceIdMonthly === priceId) {
      return { plan, billingCycle: 'monthly' };
    }
    if (config.stripePriceIdYearly && config.stripePriceIdYearly === priceId) {
      return { plan, billingCycle: 'yearly' };
    }
  }
  return null;
}
