import { Worker, Job, DelayedError } from 'bullmq';
import prisma from '../lib/prisma';
import { redisConnection, SMSJobData } from '../lib/queue';
import { maybeEnqueueUsageEvent } from '../lib/usageBilling';
import { validateSMSMessage, validatePhone } from '../middleware/smsValidator';
import { checkSmsRateLimit } from '../middleware/rateLimiter';
import { sendLowCreditEmail } from '../lib/mailer';
import { sendWhatsAppMessage } from '../lib/whatsapp';

const LOW_CREDIT_THRESHOLD = 10;

async function sendSMS(phone: string, message: string): Promise<void> {
  // TODO: SMS entegrasyonu buraya gelecek
  console.log(`[SMS] → ${phone}: ${message}`);
}

async function processJob(job: Job<SMSJobData>): Promise<void> {
  const { orderId, phone, customerName, total, confirmUrl, cancelUrl, statusUrl } = job.data;

  // Fetch order + shop early (hours, credit, rate-limit)
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      shopId: true,
      shop: { select: { userId: true, smsStartHour: true, smsEndHour: true, smsTemplate: true, notificationChannel: true } },
    },
  });

  // Shop-specific SMS hour check
  const startHour = order?.shop.smsStartHour ?? 9;
  const endHour   = order?.shop.smsEndHour   ?? 21;
  const currHour  = new Date().getHours();

  if (currHour < startHour || currHour >= endHour) {
    const now  = new Date();
    const next = new Date(now);
    next.setHours(startHour, 0, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    const delay = next.getTime() - now.getTime();
    console.log(`[SMS] Saat ${currHour} — job #${job.id} ${startHour}:00'da yeniden denenecek`);
    await job.moveToDelayed(Date.now() + delay, job.token);
    throw new DelayedError();
  }

  // Telefon validasyonu
  const phoneCheck = validatePhone(phone);
  if (!phoneCheck.valid) {
    console.error(`[SMS] Geçersiz telefon — Order #${orderId}: ${phoneCheck.error}`);
    await prisma.sMSLog.create({
      data: { phone, message: '', status: 'FAILED', errorMessage: phoneCheck.error, orderId },
    });
    throw new Error(phoneCheck.error);
  }

  // 6 haneli OTP üret ve order'a kaydet
  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  await prisma.order.update({
    where: { id: orderId },
    data: { otpCode: otp },
  });

  const shopTemplate = order?.shop.smsTemplate;
  const baseMessage = shopTemplate
    ? shopTemplate
        .replace('{isim}', customerName)
        .replace('{tutar}', total.toFixed(2))
        .replace('{link}', confirmUrl)
        .replace('{status_link}', statusUrl ?? '')
        .replace('{siparis_no}', String(orderId))
    : `Merhaba ${customerName}, ${total.toFixed(2)} TL tutarındaki siparişiniz alındı. ` +
      `Onaylamak: ${confirmUrl} | İptal: ${cancelUrl}${statusUrl ? ` | Durum: ${statusUrl}` : ''}`;
  const message = `${baseMessage} Doğrulama kodunuz: ${otp} (15 dakika geçerli)`;

  // Mesaj validasyonu
  const msgCheck = validateSMSMessage(message);
  if (!msgCheck.valid) {
    console.error(`[SMS] Geçersiz mesaj — Order #${orderId}: ${msgCheck.error}`);
    await prisma.sMSLog.create({
      data: { phone, message, status: 'FAILED', errorMessage: msgCheck.error, orderId },
    });
    throw new Error(msgCheck.error);
  }

  // Shop başına saatlik SMS rate limit + kredi kontrolü
  if (order) {
    const user = await prisma.user.findUnique({
      where: { id: order.shop.userId },
      select: { id: true, smsCredits: true },
    });
    if (!user || user.smsCredits <= 0) {
      const errMsg = 'Yetersiz kredi';
      console.error(`[SMS] Kredi yetersiz — Order #${orderId}: ${errMsg}`);
      await prisma.sMSLog.create({
        data: { phone, message, status: 'FAILED', errorMessage: errMsg, orderId },
      });
      throw new Error(errMsg);
    }

    const rateCheck = await checkSmsRateLimit(order.shopId);
    if (!rateCheck.allowed) {
      const errMsg = `Shop #${order.shopId} saatlik SMS limitine ulaştı (max ${100})`;
      console.error(`[SMS] Rate limit — Order #${orderId}: ${errMsg}`);
      await prisma.sMSLog.create({
        data: { phone, message, status: 'FAILED', errorMessage: errMsg, orderId },
      });
      throw new Error(errMsg);
    }
    console.log(`[SMS] Rate limit — Shop #${order.shopId} bu saat ${100 - rateCheck.remaining}/100 SMS kullandı`);
  }

  const channel = order?.shop.notificationChannel ?? 'sms';

  // WhatsApp gönderimi
  if (channel === 'whatsapp' || channel === 'both') {
    if (order) {
      const wpUser = await prisma.user.findUnique({
        where: { id: order.shop.userId },
        select: { id: true, whatsappCredits: true },
      });

      if (!wpUser || wpUser.whatsappCredits <= 0) {
        console.warn(`[WhatsApp] Yetersiz kredi — Order #${orderId}, SMS'e fallback`);
        // SMS'e fallback yap
        await sendSMS(phone, message);
        if (order) {
          const [, smsLog] = await prisma.$transaction([
            prisma.user.update({
              where: { id: order.shop.userId },
              data: { smsCredits: { decrement: 1 } },
              select: { id: true },
            }),
            prisma.sMSLog.create({ data: { phone, message, status: 'SENT', orderId } }),
            prisma.creditTransaction.create({
              data: { userId: order.shop.userId, amount: -1, type: 'USAGE', description: `Sipariş #${orderId} için SMS (WP fallback)` },
            }),
          ]);
          await maybeEnqueueUsageEvent(order.shopId, smsLog.id, 'sms_sent');
        }
      } else {
        try {
          await sendWhatsAppMessage(phone, message);
          const [, smsLog] = await prisma.$transaction([
            prisma.user.update({
              where: { id: order.shop.userId },
              data: { whatsappCredits: { decrement: 1 } },
              select: { id: true },
            }),
            prisma.sMSLog.create({ data: { phone, message, status: 'SENT', orderId } }),
            prisma.creditTransaction.create({
              data: { userId: order.shop.userId, amount: -1, type: 'USAGE', description: `Sipariş #${orderId} için WhatsApp gönderildi` },
            }),
          ]);
          await maybeEnqueueUsageEvent(order.shopId, smsLog.id, 'whatsapp_sent');
        } catch (err) {
          console.error(`[WhatsApp] Gönderilemedi — Order #${orderId}:`, err);
          await prisma.sMSLog.create({ data: { phone, message, status: 'FAILED', errorMessage: String(err), orderId } });
          throw err;
        }
      }
    }
  }

  // SMS gönderimi
  if (channel === 'sms' || channel === 'both') {
    await sendSMS(phone, message);

    if (order) {
      const [updatedUser, smsLog] = await prisma.$transaction([
        prisma.user.update({
          where: { id: order.shop.userId },
          data: { smsCredits: { decrement: 1 } },
          select: { id: true, email: true, name: true, smsCredits: true },
        }),
        prisma.sMSLog.create({ data: { phone, message, status: 'SENT', orderId } }),
        prisma.creditTransaction.create({
          data: { userId: order.shop.userId, amount: -1, type: 'USAGE', description: `Sipariş #${orderId} için SMS gönderildi` },
        }),
      ]);

      if (updatedUser.smsCredits < LOW_CREDIT_THRESHOLD) {
        sendLowCreditEmail(updatedUser.email, updatedUser.name ?? updatedUser.email, updatedUser.smsCredits)
          .catch(err => console.error('[smsWorker] Low credit email gönderilemedi:', err));
      }

      await maybeEnqueueUsageEvent(order.shopId, smsLog.id, 'sms_sent');
    } else {
      await prisma.sMSLog.create({ data: { phone, message, status: 'SENT', orderId } });
    }
  }

  console.log(`[SMS] ✓ Gönderildi — Order #${orderId}, ${phone}`);
}

export const smsWorker = new Worker<SMSJobData>('sms-queue', processJob, {
  connection: redisConnection,
  concurrency: 5,
});

smsWorker.on('failed', (job, err) => {
  console.error(`[SMS] ✗ Job #${job?.id} başarısız:`, err.message);
});

smsWorker.on('completed', (job) => {
  console.log(`[SMS] ✓ Job #${job.id} tamamlandı`);
});
