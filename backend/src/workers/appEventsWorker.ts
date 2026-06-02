/**
 * Faz C — Shopify App Events (usage billing) worker.
 *
 * İki katmanlı idempotency:
 *  1. enqueueUsageEvent jobId = usage:<idempotencyKey> (aktif kuyrukta çift enqueue önler)
 *  2. AppUsageEvent.idempotencyKey @unique (DB) + Shopify'ın kalıcı idempotency_key'i (çift fatura önler)
 *
 * Hata yönetimi:
 *  - ok            → status='SENT', sentAt
 *  - permanent hata → status='FAILED' (retry YOK, ack) + SecurityLog
 *  - geçici hata    → throw → BullMQ exponential backoff retry (queue: 5 attempts)
 */

import { Worker, Job } from 'bullmq';
import prisma from '../lib/prisma';
import { redisConnection, AppEventJobData } from '../lib/queue';
import { sendUsageEvent } from '../lib/appEvents';
import { logSecurityEvent } from '../lib/securityLog';

export async function processAppEventJob(data: AppEventJobData): Promise<void> {
  const { shopId, shopGid, eventHandle, idempotencyKey, value } = data;

  // a. AppUsageEvent (idempotencyKey @unique) — race-safe upsert. Zaten SENT ise skip.
  const record = await prisma.appUsageEvent.upsert({
    where: { idempotencyKey },
    update: {},
    create: { idempotencyKey, shopId, eventHandle, value, status: 'PENDING' },
  });
  if (record.status === 'SENT') {
    console.log(`[app-events] ${idempotencyKey} zaten SENT — skip`);
    return;
  }

  // b. attempts++ → gönder
  await prisma.appUsageEvent.update({
    where: { id: record.id },
    data: { attempts: { increment: 1 } },
  });

  const result = await sendUsageEvent({ shopGid, eventHandle, idempotencyKey, value });

  if (result.ok) {
    await prisma.appUsageEvent.update({
      where: { id: record.id },
      data: { status: 'SENT', sentAt: new Date() },
    });
    return;
  }

  if (result.permanent) {
    await prisma.appUsageEvent.update({
      where: { id: record.id },
      data: { status: 'FAILED' },
    });
    await logSecurityEvent(
      'shopify',
      '/app-events',
      `usage event kalıcı hata ${idempotencyKey}: ${JSON.stringify(result.raw)}`,
    );
    return; // retry yok
  }

  // geçici hata → BullMQ retry tetikle
  throw new Error(`usage event geçici hata: ${idempotencyKey}`);
}

export function startAppEventsWorker(): Worker<AppEventJobData> {
  const worker = new Worker<AppEventJobData>(
    'app-events-queue',
    (job: Job<AppEventJobData>) => processAppEventJob(job.data),
    { connection: redisConnection, concurrency: 3 },
  );
  worker.on('failed', (job, err) => {
    console.error(`[app-events] job=${job?.id} failed:`, err.message);
  });
  worker.on('completed', (job) => {
    console.log(`[app-events] job=${job.id} done`);
  });
  return worker;
}
