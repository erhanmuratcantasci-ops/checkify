import Stripe from 'stripe';

// Paylaşılan Stripe client + dashboard URL — billing.ts ve credits.ts ortak kullanır.
// TEST MODE: STRIPE_SECRET_KEY=sk_test_...
export const stripe = new Stripe(process.env['STRIPE_SECRET_KEY'] || '');

export const DASHBOARD_URL = process.env['DASHBOARD_URL'] || 'https://chekkify.com';
