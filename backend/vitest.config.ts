import 'dotenv/config';
import { defineConfig } from 'vitest/config';

// Lokal DATABASE_URL'den izole bir test DB URL'i türet (checkify -> checkify_test).
// Gerçek/prod DB'ye asla yazılmaz; testler yalnızca checkify_test üzerinde çalışır.
const base = process.env['DATABASE_URL'] || 'postgresql://postgres:postgres@localhost:5432/checkify';
const testDatabaseUrl = base.replace(/\/checkify(\?|$)/, '/checkify_test$1');

export default defineConfig({
  test: {
    globalSetup: ['./test/globalSetup.ts'],
    fileParallelism: false, // tek test DB — dosyalar sıralı koşsun
    env: {
      DATABASE_URL: testDatabaseUrl,
      STRIPE_SECRET_KEY: 'sk_test_dummy',
      STRIPE_WEBHOOK_SECRET: 'whsec_test_secret_chekkify',
      JWT_SECRET: 'test_jwt_secret',
      DASHBOARD_URL: 'http://localhost:3000',
      STRIPE_PRICE_STARTER_MONTHLY: 'price_test_starter_monthly',
      STRIPE_PRICE_STARTER_YEARLY: 'price_test_starter_yearly',
      STRIPE_PRICE_PRO_MONTHLY: 'price_test_pro_monthly',
      STRIPE_PRICE_PRO_YEARLY: 'price_test_pro_yearly',
      STRIPE_PRICE_BUSINESS_MONTHLY: 'price_test_business_monthly',
      STRIPE_PRICE_BUSINESS_YEARLY: 'price_test_business_yearly',
    },
  },
});
