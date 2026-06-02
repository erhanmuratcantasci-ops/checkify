import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ enqueueUsageEvent: vi.fn() }));
vi.mock('../src/lib/queue', () => ({ enqueueUsageEvent: mocks.enqueueUsageEvent }));

import { maybeEnqueueUsageEvent } from '../src/lib/usageBilling';
import { resetDb, createUser, prisma } from './helpers';

async function makeShop(opts: { billingSource: 'STRIPE' | 'SHOPIFY'; gid: string | null }): Promise<number> {
  const user = await createUser({ plan: 'PRO', billingSource: opts.billingSource });
  const shop = await prisma.shop.create({
    data: { name: 'S', shopDomain: `s${user.id}.myshopify.com`, userId: user.id, shopifyShopGid: opts.gid },
  });
  return shop.id;
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
});

describe('maybeEnqueueUsageEvent — gating', () => {
  it('SHOPIFY + gid → enqueue (doğru idempotencyKey/handle/value)', async () => {
    const shopId = await makeShop({ billingSource: 'SHOPIFY', gid: 'gid://shopify/Shop/77' });
    await maybeEnqueueUsageEvent(shopId, 555, 'whatsapp_sent');

    expect(mocks.enqueueUsageEvent).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueUsageEvent).toHaveBeenCalledWith({
      shopId,
      shopGid: 'gid://shopify/Shop/77',
      eventHandle: 'whatsapp_sent',
      idempotencyKey: 'wa:555',
      value: 1,
    });
  });

  it('SMS handle → idempotencyKey "sms:<id>"', async () => {
    const shopId = await makeShop({ billingSource: 'SHOPIFY', gid: 'gid://shopify/Shop/88' });
    await maybeEnqueueUsageEvent(shopId, 999, 'sms_sent');
    expect(mocks.enqueueUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'sms:999', eventHandle: 'sms_sent' }),
    );
  });

  it('STRIPE user → enqueue YOK', async () => {
    const shopId = await makeShop({ billingSource: 'STRIPE', gid: 'gid://shopify/Shop/99' });
    await maybeEnqueueUsageEvent(shopId, 1, 'sms_sent');
    expect(mocks.enqueueUsageEvent).not.toHaveBeenCalled();
  });

  it('SHOPIFY ama gid yok → enqueue YOK', async () => {
    const shopId = await makeShop({ billingSource: 'SHOPIFY', gid: null });
    await maybeEnqueueUsageEvent(shopId, 1, 'sms_sent');
    expect(mocks.enqueueUsageEvent).not.toHaveBeenCalled();
  });

  it('fire-and-forget: enqueue throw etse bile maybeEnqueue throw ETMEZ', async () => {
    const shopId = await makeShop({ billingSource: 'SHOPIFY', gid: 'gid://shopify/Shop/77' });
    mocks.enqueueUsageEvent.mockRejectedValueOnce(new Error('redis down'));
    await expect(maybeEnqueueUsageEvent(shopId, 1, 'sms_sent')).resolves.toBeUndefined();
  });
});
