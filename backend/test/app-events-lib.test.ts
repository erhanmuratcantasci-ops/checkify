import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getAppEventsToken, sendUsageEvent, _resetAppEventsTokenCache } from '../src/lib/appEvents';

// Event POST yanıtını test başına ayarlanabilir kıl.
let eventResponse: { status: number; body: Record<string, unknown> };
let tokenCallCount = 0;
let lastEventBody: Record<string, unknown> | null = null;

function installFetchMock() {
  tokenCallCount = 0;
  lastEventBody = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: { body?: string }) => {
      const u = String(url);
      if (u.includes('/auth/access_token')) {
        tokenCallCount += 1;
        return { ok: true, status: 200, json: async () => ({ access_token: `tok_${tokenCallCount}`, expires_in: 3600 }) } as Response;
      }
      if (u.includes('/event')) {
        lastEventBody = JSON.parse(init?.body ?? '{}');
        return { status: eventResponse.status, json: async () => eventResponse.body } as Response;
      }
      return { status: 404, json: async () => ({}) } as Response;
    }),
  );
}

beforeEach(() => {
  _resetAppEventsTokenCache();
  eventResponse = { status: 202, body: { success: true } };
  installFetchMock();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('appEvents — token cache', () => {
  it('2. çağrı yeni token ALMAZ (cache)', async () => {
    await sendUsageEvent({ shopGid: 'gid://shopify/Shop/1', eventHandle: 'sms_sent', idempotencyKey: 'sms:1' });
    await sendUsageEvent({ shopGid: 'gid://shopify/Shop/1', eventHandle: 'sms_sent', idempotencyKey: 'sms:2' });
    expect(tokenCallCount).toBe(1);
  });

  it('getAppEventsToken aynı token\'ı döndürür', async () => {
    const a = await getAppEventsToken();
    const b = await getAppEventsToken();
    expect(a).toBe(b);
    expect(tokenCallCount).toBe(1);
  });
});

describe('appEvents — event body şekli', () => {
  it('shop_id gid, value>0, idempotency_key ≤64, timestamp ≤5dk gelecek değil', async () => {
    await sendUsageEvent({ shopGid: 'gid://shopify/Shop/123', eventHandle: 'whatsapp_sent', idempotencyKey: 'wa:42', value: 1 });
    expect(lastEventBody).toBeTruthy();
    expect(lastEventBody!['shop_id']).toBe('gid://shopify/Shop/123');
    expect(lastEventBody!['event_handle']).toBe('whatsapp_sent');
    expect(lastEventBody!['idempotency_key']).toBe('wa:42');
    expect(String(lastEventBody!['idempotency_key']).length).toBeLessThanOrEqual(64);
    const attrs = lastEventBody!['attributes'] as { value: number };
    expect(attrs.value).toBeGreaterThan(0);
    const ts = new Date(lastEventBody!['timestamp'] as string).getTime();
    expect(ts).toBeLessThanOrEqual(Date.now() + 1000); // şimdi; gelecek değil
    expect(ts).toBeGreaterThan(Date.now() - 60000);
  });
});

describe('appEvents — yanıt sınıflandırma', () => {
  it('202 success:true → ok', async () => {
    eventResponse = { status: 202, body: { success: true } };
    const r = await sendUsageEvent({ shopGid: 'g', eventHandle: 'sms_sent', idempotencyKey: 'k1' });
    expect(r.ok).toBe(true);
    expect(r.permanent).toBe(false);
  });

  it('202 success:false (RESULT_STATUS_FAILURE) → KALICI hata (retry yok)', async () => {
    eventResponse = { status: 202, body: { success: false, result_status: 'RESULT_STATUS_FAILURE' } };
    const r = await sendUsageEvent({ shopGid: 'g', eventHandle: 'sms_sent', idempotencyKey: 'k2' });
    expect(r.ok).toBe(false);
    expect(r.permanent).toBe(true);
  });

  it('4xx → kalıcı; 429 → geçici; 5xx → geçici', async () => {
    eventResponse = { status: 400, body: {} };
    expect((await sendUsageEvent({ shopGid: 'g', eventHandle: 'sms_sent', idempotencyKey: 'k3' })).permanent).toBe(true);
    eventResponse = { status: 429, body: {} };
    const rl = await sendUsageEvent({ shopGid: 'g', eventHandle: 'sms_sent', idempotencyKey: 'k4' });
    expect(rl.ok).toBe(false);
    expect(rl.permanent).toBe(false);
    eventResponse = { status: 503, body: {} };
    const se = await sendUsageEvent({ shopGid: 'g', eventHandle: 'sms_sent', idempotencyKey: 'k5' });
    expect(se.ok).toBe(false);
    expect(se.permanent).toBe(false);
  });
});
