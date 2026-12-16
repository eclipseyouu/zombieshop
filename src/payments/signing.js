import crypto from 'node:crypto';

export function signWebhook(secret, timestamp, rawBody) {
  return crypto.createHmac('sha256', String(secret)).update(`${timestamp}.${rawBody}`).digest('hex');
}

export function verifyWebhookSignature({ secret, timestamp, rawBody, signature, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!secret || !timestamp || !signature || typeof rawBody !== 'string') {
    return { ok: false, reason: 'missing_headers' };
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'bad_timestamp' };
  if (Math.abs(nowSec - ts) > toleranceSec) return { ok: false, reason: 'timestamp_expired' };
  const expected = signWebhook(secret, timestamp, rawBody);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature).toLowerCase(), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'bad_signature' };
  }
  return { ok: true };
}
