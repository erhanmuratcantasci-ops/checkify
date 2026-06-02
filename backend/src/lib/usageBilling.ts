import prisma from './prisma';
import { enqueueUsageEvent } from './queue';

// Faz C — Shopify usage billing gating. Başarılı SMSLog SENT sonrası, commit DIŞINDA çağrılır.
// SADECE billingSource==='SHOPIFY' && shopifyShopGid varsa App Events queue'ya job ekler.
// FIRE-AND-FORGET: enqueue hatası gönderimi/SMSLog'u ETKİLEMEZ (try/catch ile yutulur).
export async function maybeEnqueueUsageEvent(
  shopId: number,
  smsLogId: number,
  eventHandle: 'sms_sent' | 'whatsapp_sent',
): Promise<void> {
  try {
    const shop = await prisma.shop.findUnique({
      where: { id: shopId },
      select: { shopifyShopGid: true, user: { select: { billingSource: true } } },
    });
    if (shop?.user.billingSource !== 'SHOPIFY' || !shop.shopifyShopGid) return; // STRIPE → no-op
    const prefix = eventHandle === 'whatsapp_sent' ? 'wa' : 'sms';
    await enqueueUsageEvent({
      shopId,
      shopGid: shop.shopifyShopGid,
      eventHandle,
      idempotencyKey: `${prefix}:${smsLogId}`,
      value: 1,
    });
  } catch (err) {
    console.error('[usage] App Events enqueue başarısız (fire-and-forget):', err);
  }
}
