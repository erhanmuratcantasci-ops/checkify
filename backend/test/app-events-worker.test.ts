import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

// queue.ts'i mock'la → appEventsWorker import edilince gerçek BullMQ Queue (Redis) kurulmasın.
vi.mock('../src/lib/queue', () => ({ redisConnection: {} }));

const mocks = vi.hoisted(() => ({ sendUsageEvent: vi.fn() }));
vi.mock('../src/lib/appEvents', () => ({ sendUsageEvent: mocks.sendUsageEvent }));

import { processAppEventJob } from '../src/workers/appEventsWorker';
import { resetDb, prisma } from './helpers';

const baseJob = {
  shopId: 1,
  shopGid: 'gid://shopify/Shop/1',
  eventHandle: 'sms_sent',
  value: 1,
};

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await resetDb();
  vi.clearAllMocks();
});

describe('appEventsWorker.processAppEventJob', () => {
  it('ok → AppUsageEvent SENT + sentAt + attempts=1', async () => {
    mocks.sendUsageEvent.mockResolvedValue({ ok: true, permanent: false, raw: {} });
    await processAppEventJob({ ...baseJob, idempotencyKey: 'sms:100' });

    const rec = await prisma.appUsageEvent.findUnique({ where: { idempotencyKey: 'sms:100' } });
    expect(rec?.status).toBe('SENT');
    expect(rec?.sentAt).toBeInstanceOf(Date);
    expect(rec?.attempts).toBe(1);
    expect(mocks.sendUsageEvent).toHaveBeenCalledTimes(1);
  });

  it('kalıcı hata → FAILED, retry YOK (throw etmez), SecurityLog yazılır', async () => {
    mocks.sendUsageEvent.mockResolvedValue({ ok: false, permanent: true, raw: { result_status: 'RESULT_STATUS_FAILURE' } });
    await expect(processAppEventJob({ ...baseJob, idempotencyKey: 'sms:101' })).resolves.toBeUndefined();

    const rec = await prisma.appUsageEvent.findUnique({ where: { idempotencyKey: 'sms:101' } });
    expect(rec?.status).toBe('FAILED');

    const logs = await prisma.securityLog.findMany({ where: { endpoint: '/app-events' } });
    expect(logs.length).toBe(1);
    expect(logs[0]!.reason).toContain('sms:101');
  });

  it('geçici hata → throw (BullMQ retry), kayıt SENT olmaz', async () => {
    mocks.sendUsageEvent.mockResolvedValue({ ok: false, permanent: false, raw: {} });
    await expect(processAppEventJob({ ...baseJob, idempotencyKey: 'sms:102' })).rejects.toThrow();

    const rec = await prisma.appUsageEvent.findUnique({ where: { idempotencyKey: 'sms:102' } });
    expect(rec?.status).toBe('PENDING'); // SENT değil → tekrar denenir
    expect(rec?.attempts).toBe(1);
  });

  it('idempotency: aynı key 2x → tek AppUsageEvent, tek POST (2. skip)', async () => {
    mocks.sendUsageEvent.mockResolvedValue({ ok: true, permanent: false, raw: {} });
    await processAppEventJob({ ...baseJob, idempotencyKey: 'sms:dup' });
    await processAppEventJob({ ...baseJob, idempotencyKey: 'sms:dup' });

    const count = await prisma.appUsageEvent.count({ where: { idempotencyKey: 'sms:dup' } });
    expect(count).toBe(1);
    expect(mocks.sendUsageEvent).toHaveBeenCalledTimes(1); // 2. çağrı SENT görüp skip
  });
});
