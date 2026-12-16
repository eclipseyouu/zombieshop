import { AppError } from './errors.js';
import { setFlash } from './flash.js';

export function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function wantsJson(req) {
  const accept = String(req.get('accept') || '');
  return Boolean(req.xhr) || accept.includes('application/json') || req.path.startsWith('/api/');
}

export function safeBack(value, fallback = '/') {
  const s = String(value || '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//') || s.includes('\\') || s.includes('\r') || s.includes('\n')) return fallback;
  return s;
}

export function safeNext(value, fallback = '/account') {
  return safeBack(value, fallback);
}

export function requireUser(req, res, next) {
  if (req.user) return next();
  if (wantsJson(req)) return res.status(401).json({ ok: false, error: 'Требуется вход в аккаунт', code: 'unauthorized' });
  setFlash(req, 'info', 'Войдите в аккаунт, чтобы продолжить');
  return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
}

export function isUserFacingError(error) {
  return error instanceof AppError
    || ['PaymentStateError', 'PaymentGatewayError', 'WebhookVerificationError'].includes(error && error.name);
}
