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
      BASE_URL: 'http://localhost:3001',
      SHOPIFY_API_KEY: 'test_shopify_api_key',
      SHOPIFY_API_SECRET: 'test_shopify_api_secret',
      SHOPIFY_WEBHOOK_SECRET: 'test_shopify_webhook_secret',
      SHOPIFY_APP_HANDLE: 'chekkify-test',
      STRIPE_PRICE_STARTER_MONTHLY: 'price_test_starter_monthly',
      STRIPE_PRICE_STARTER_YEARLY: 'price_test_starter_yearly',
      STRIPE_PRICE_PRO_MONTHLY: 'price_test_pro_monthly',
      STRIPE_PRICE_PRO_YEARLY: 'price_test_pro_yearly',
      STRIPE_PRICE_BUSINESS_MONTHLY: 'price_test_business_monthly',
      STRIPE_PRICE_BUSINESS_YEARLY: 'price_test_business_yearly',
      STRIPE_PRICE_SMS_500: 'price_test_sms_500',
      STRIPE_PRICE_SMS_1000: 'price_test_sms_1000',
      STRIPE_PRICE_SMS_2500: 'price_test_sms_2500',
      STRIPE_PRICE_SMS_5000: 'price_test_sms_5000',
      STRIPE_PRICE_WA_500: 'price_test_wa_500',
      STRIPE_PRICE_WA_1000: 'price_test_wa_1000',
      STRIPE_PRICE_WA_2500: 'price_test_wa_2500',
      STRIPE_PRICE_WA_5000: 'price_test_wa_5000',
    },
  },
});
