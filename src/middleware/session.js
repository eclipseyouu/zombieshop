import { AppError } from '../utils/errors.js';
import { safeEqual } from '../utils/crypto.js';

export function parseCookies(header) {
  const result = {};
  const raw = String(header || '');
  if (!raw) return result;
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}

export function createFlashHelpers() {
  function setFlash(res, type, message) {
    const payload = encodeURIComponent(JSON.stringify([{ type, message }]));
    res.cookie('zmb_flash', payload, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 1000
    });
  }

  function flashMiddleware(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    let flashes = [];
    if (cookies.zmb_flash) {
      try {
        const parsed = JSON.parse(decodeURIComponent(cookies.zmb_flash));
        if (Array.isArray(parsed)) flashes = parsed.filter((f) => f && typeof f.message === 'string').slice(0, 3);
      } catch {
        flashes = [];
      }
      res.clearCookie('zmb_flash', { path: '/' });
    }
    res.locals.flashes = flashes;
    res.locals.flash = flashes[0] || null;
    next();
  }

  return { setFlash, flashMiddleware };
}

export function createSessionMiddleware({ authService, users, sessions, config }) {
  return (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    const cookies = parseCookies(req.headers.cookie);
    let sessionId = authService.verifySessionCookie(cookies.zmb_sid);
    let session = sessionId ? sessions.find(sessionId) : null;
    const now = new Date().toISOString();
    if (session && session.expires_at <= now) {
      sessions.delete(session.id);
      session = null;
    }
    if (!session) {
      const created = authService.createSession({ userId: null });
      authService.setSessionCookie(res, created.id, config.sessionTtlHours);
      session = sessions.find(created.id);
    } else {
      try { sessions.touch(session.id); } catch { /* non-critical */ }
    }
    req.sessionId = session.id;
    req.sessionRow = session;
    req.csrfToken = session.csrf_token;
    let user = session.user_id ? users.findById(session.user_id) : null;
    if (user && user.is_blocked) user = null;
    req.user = user || null;

    res.locals.currentUser = req.user;
    res.locals.csrfToken = req.csrfToken;
    res.locals.sessionId = req.sessionId;
    res.locals.currentPath = req.path;
    res.locals.currentQuery = req.query || {};
    res.locals.indexingEnabled = Boolean(config.indexingEnabled);
    res.locals.docsPublic = Boolean(config.docsPublic);
    res.locals.deliveryMode = config.deliveryMode;
    res.locals.supportEnabled = Boolean(config.supportEnabled);
    res.locals.appUrl = config.appUrl;
    res.locals.zombiePayUrl = config.zombiePay.url;
    res.locals.flashes = res.locals.flashes || [];
    res.locals.flash = res.locals.flash || null;
    next();
  };
}

export function wantsJson(req) {
  if (req.path.startsWith('/api/')) return true;
  const accept = String(req.headers.accept || '');
  if (accept.includes('application/json') && !accept.includes('text/html')) return true;
  if (String(req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest') return true;
  const contentType = String(req.headers['content-type'] || '');
  return contentType.includes('application/json') && !accept.includes('text/html');
}

export function createCsrfMiddleware() {
  const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
  return (req, res, next) => {
    if (safeMethods.has(req.method)) return next();
    const token = String(req.headers['x-csrf-token'] || req.body?._csrf || '');
    const expected = String(req.csrfToken || '');
    if (!token || !expected || !safeEqual(token, expected)) {
      return next(new AppError('CSRF_INVALID', 'Сессия устарела или запрос не подтверждён. Обновите страницу и попробуйте снова.', 403));
    }
    next();
  };
}

export function createAuthMiddleware() {
  function requireAuth(req, res, next) {
    if (req.user) return next();
    if (wantsJson(req)) {
      return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Войдите в аккаунт' } });
    }
    const nextPath = req.method === 'GET' ? req.originalUrl : '';
    const target = `/login${nextPath && nextPath.startsWith('/') && !nextPath.startsWith('//') ? `?next=${encodeURIComponent(nextPath)}` : ''}`;
    return res.redirect(target);
  }

  function requireAdmin(req, res, next) {
    if (!req.user) {
      if (wantsJson(req)) return res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Требуется вход администратора' } });
      const nextPath = req.method === 'GET' ? req.originalUrl : '';
      return res.redirect(`/login${nextPath ? `?next=${encodeURIComponent(nextPath)}` : ''}`);
    }
    if (req.user.role !== 'admin') {
      return next(new AppError('FORBIDDEN', 'Доступ запрещён: раздел только для администраторов', 403));
    }
    return next();
  }

  return { requireAuth, requireAdmin };
}

export function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 30, message = 'Слишком много попыток. Попробуйте позже.' } = {}) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, Math.min(windowMs, 60000));
  if (typeof timer.unref === 'function') timer.unref();

  function middleware(req, res, next) {
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      if (wantsJson(req)) {
        return res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message } });
      }
      const error = new AppError('RATE_LIMITED', `${message} Повторите попытку через ${Math.ceil(retryAfter / 60)} мин.`, 429);
      return next(error);
    }
    return next();
  }

  middleware.reset = () => hits.clear();
  return middleware;
}
