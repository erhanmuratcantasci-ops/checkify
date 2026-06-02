// Ekstra kredi paketleri — Stripe one-time ödeme (mode: 'payment').
// Fiyat KOD tarafından belirlenmez; Stripe Dashboard'da kurulan Price'tan gelir.
// Burada yalnızca paket → kaç kredi eşlemesi ve env'deki Price ID tutulur.

export type CreditType = 'sms' | 'whatsapp';

export interface CreditPackage {
  type: CreditType;
  credits: number;
  currency: string; // ISO 4217 — şimdilik 'GBP'
  stripePriceId: string | null; // env'den; kurulmadıysa null
}

const env = (key: string): string | null => process.env[key] || null;

// Her tür için 4 sabit paket. Custom/serbest miktar YOK (Stripe Price ID'ye eşlenemez).
export const CREDIT_PACKAGES: CreditPackage[] = [
  { type: 'sms', credits: 500, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_SMS_500') },
  { type: 'sms', credits: 1000, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_SMS_1000') },
  { type: 'sms', credits: 2500, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_SMS_2500') },
  { type: 'sms', credits: 5000, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_SMS_5000') },
  { type: 'whatsapp', credits: 500, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_WA_500') },
  { type: 'whatsapp', credits: 1000, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_WA_1000') },
  { type: 'whatsapp', credits: 2500, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_WA_2500') },
  { type: 'whatsapp', credits: 5000, currency: 'GBP', stripePriceId: env('STRIPE_PRICE_WA_5000') },
];

// Geçerli (type, credits) paketini döndür; yoksa null.
export function getCreditPackage(type: string, credits: number): CreditPackage | null {
  return (
    CREDIT_PACKAGES.find((p) => p.type === type && p.credits === credits) ?? null
  );
}
