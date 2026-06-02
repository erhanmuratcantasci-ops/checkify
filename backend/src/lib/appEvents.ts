// Shopify App Events API — usage billing (App Pricing).
// Token: client credentials → JWT (cache'lenir). Event: POST .../app/{version}/event.
// NOT: App Events 'value' (miktar) gönderir, fiyat DEĞİL — meter fiyatı Partner Dashboard'da.

const TOKEN_URL = 'https://api.shopify.com/auth/access_token';
const EVENTS_BASE = 'https://api.shopify.com/app';
const EXPIRY_BUFFER_MS = 60_000; // expiry'den 1dk önce yenile

let cachedToken: { token: string; expiresAt: number } | null = null;

// Test/temizlik için cache sıfırlama.
export function _resetAppEventsTokenCache(): void {
  cachedToken = null;
}

export async function getAppEventsToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - EXPIRY_BUFFER_MS) {
    return cachedToken.token;
  }
  const clientId = process.env['SHOPIFY_APP_CLIENT_ID'] || '';
  const clientSecret = process.env['SHOPIFY_APP_CLIENT_SECRET'] || '';

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
    }),
  });
  if (!res.ok) throw new Error(`App Events token alınamadı: HTTP ${res.status}`);

  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('App Events token yanıtı geçersiz');

  const ttlMs = (data.expires_in ?? 3600) * 1000;
  cachedToken = { token: data.access_token, expiresAt: Date.now() + ttlMs };
  return cachedToken.token;
}

export interface SendUsageResult {
  ok: boolean;
  permanent: boolean; // true → retry edilmemeli (kalıcı hata)
  raw: unknown;
}

export interface SendUsageParams {
  shopGid: string; // gid://shopify/Shop/...
  eventHandle: string; // "sms_sent" | "whatsapp_sent"
  idempotencyKey: string; // ≤64 char, kalıcı idempotent
  value?: number; // miktar (>0)
}

export async function sendUsageEvent(params: SendUsageParams): Promise<SendUsageResult> {
  const value = params.value ?? 1;

  // Token hatası → geçici (retry).
  let token: string;
  try {
    token = await getAppEventsToken();
  } catch (err) {
    return { ok: false, permanent: false, raw: String(err) };
  }

  const version = process.env['SHOPIFY_APP_EVENTS_VERSION'] || '2026-01';

  try {
    const res = await fetch(`${EVENTS_BASE}/${version}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shop_id: params.shopGid,
        event_handle: params.eventHandle,
        timestamp: new Date().toISOString(), // şimdi (<5dk gelecek değil)
        idempotency_key: params.idempotencyKey,
        attributes: { value },
      }),
    });

    const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;

    if (res.status === 202) {
      // 202 ≠ billing geçti. success/result_status kontrol et.
      const success = raw['success'];
      const result = raw['result_status'] ?? raw['result'];
      if (success === false || result === 'RESULT_STATUS_FAILURE') {
        // billing döngüsü dışı / value≤0 vb. → KALICI hata.
        return { ok: false, permanent: true, raw };
      }
      return { ok: true, permanent: false, raw };
    }

    if (res.status === 429) {
      // rate limit → geçici
      return { ok: false, permanent: false, raw };
    }
    if (res.status >= 400 && res.status < 500) {
      // bad request vb. → kalıcı (retry storm önle)
      return { ok: false, permanent: true, raw };
    }
    // 5xx → geçici
    return { ok: false, permanent: false, raw };
  } catch (err) {
    // ağ hatası → geçici
    return { ok: false, permanent: false, raw: String(err) };
  }
}
