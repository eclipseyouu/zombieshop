import path from 'node:path';
import express from 'express';
import session from 'express-session';
import { ROOT_DIR, createSqliteSessionStore } from './runtime.js';
import { generateToken } from './lib/codes.js';
import { wantsJson, asyncHandler } from './lib/http.js';
import { AppError, NotFoundError } from './lib/errors.js';
import { safeTokenEqual } from './store/orders.js';
import {
  formatPrice, formatPriceFromKopecksExact, formatDate, formatTime, discountPercent, plural,
  BADGE_LABELS, ORDER_STATUS_LABELS, PAYMENT_STATUS_LABELS, RETURN_STATUS_LABELS, REFUND_STATUS_LABELS,
} from './lib/format.js';
import { WebhookVerificationError, PaymentGatewayError } from './payments/errors.js';
import { buildShopRouter } from './routes/shop.js';
import { buildAuthRouter } from './routes/auth.js';
import { buildCheckoutRouter } from './routes/checkout.js';
import { buildAccountRouter } from './routes/account.js';
import { buildChatRouter } from './routes/chat.js';
import { buildAdminRouter } from './routes/admin.js';
import { buildDocsRouter } from './routes/docs.js';

function xmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function createApp(rt) {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  app.set('view engine', 'ejs');
  app.set('views', path.join(ROOT_DIR, 'views'));
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.static(path.join(ROOT_DIR, 'public'), { maxAge: isProd ? '7d' : 0 }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, provider: rt.payments.provider, time: new Date().toISOString() });
  });

  // Вебхук шлюза: сырое тело как строка — подпись считается именно по исходным байтам.
  app.post('/api/payments/webhook', express.text({ type: '*/*', limit: '256kb' }), asyncHandler(async (req, res, next) => {
    const rawBody = typeof req.body === 'string' ? req.body : '';
    try {
      const result = await rt.payments.handleWebhook({ headers: req.headers, rawBody });
      res.json({ ok: true, result: result.result, status: result.status || null, eventId: result.eventId || null });
    } catch (error) {
      if (error instanceof WebhookVerificationError) {
        return res.status(401).json({ ok: false, error: error.message, code: error.code });
      }
      if (error instanceof PaymentGatewayError) {
        return res.status(502).json({ ok: false, error: error.message, code: error.code });
      }
      return next(error);
    }
  }));

  app.use(session({
    name: 'zombieshop.sid',
    secret: rt.config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    store: createSqliteSessionStore(rt.db),
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 3600 * 1000, secure: false },
  }));

  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(express.json({ limit: '64kb' }));

  app.use((req, res, next) => {
    if (!req.session.csrfToken) req.session.csrfToken = generateToken(16);
    req.user = req.session.userId ? rt.users.findById(req.session.userId) : null;
    if (req.session.userId && !req.user) delete req.session.userId;

    res.locals.currentUser = req.user;
    res.locals.admin = req.session.admin === true;
    res.locals.csrfToken = req.session.csrfToken;
    res.locals.path = req.path;
    res.locals.query = req.query || {};
    res.locals.fmt = {
      price: formatPrice, exact: formatPriceFromKopecksExact, date: formatDate, time: formatTime,
      discount: discountPercent, plural,
    };
    res.locals.formatPrice = formatPrice;
    res.locals.formatDate = formatDate;
    res.locals.BADGE_LABELS = BADGE_LABELS;
    res.locals.ORDER_STATUS_LABELS = ORDER_STATUS_LABELS;
    res.locals.PAYMENT_STATUS_LABELS = PAYMENT_STATUS_LABELS;
    res.locals.RETURN_STATUS_LABELS = RETURN_STATUS_LABELS;
    res.locals.REFUND_STATUS_LABELS = REFUND_STATUS_LABELS;
    res.locals.cartCount = Object.values(req.session.cart || {}).reduce((sum, qty) => sum + (Number(qty) || 0), 0);
    res.locals.flash = req.session.flash || null;
    if (req.session.flash) delete req.session.flash;
    res.locals.year = new Date().getFullYear();
    res.locals.provider = rt.payments.provider;
    res.locals.baseUrl = String(rt.config.baseUrl).replace(/\/$/, '');
    res.locals.canonicalUrl = `${res.locals.baseUrl}${req.path}`;
    res.locals.bare = false;
    next();
  });

  app.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const token = (req.body && req.body._csrf) || req.get('x-csrf-token') || '';
    if (token && req.session.csrfToken && safeTokenEqual(token, req.session.csrfToken)) return next();
    const error = new AppError('Сессия устарела — обновите страницу и попробуйте снова', { status: 403, code: 'csrf' });
    if (req.path.startsWith('/api/') || wantsJson(req)) return res.status(403).json({ ok: false, error: error.message, code: 'csrf' });
    return next(error);
  });

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send([
      'User-agent: *', 'Allow: /', 'Disallow: /admin', 'Disallow: /account', 'Disallow: /checkout',
      'Disallow: /order', 'Disallow: /api', `Sitemap: ${String(rt.config.baseUrl).replace(/\/$/, '')}/sitemap.xml`, '',
    ].join('\n'));
  });

  app.get('/sitemap.xml', (req, res) => {
    const base = String(rt.config.baseUrl).replace(/\/$/, '');
    const urls = ['/', '/catalog', '/docs', '/docs/architecture', '/docs/integration', '/docs/testing', '/docs/debug-report', '/docs/interface'];
    for (const category of rt.products.getCategories()) urls.push(`/catalog?category=${encodeURIComponent(category.slug)}`);
    for (const product of rt.products.list({ perPage: 100 }).items) urls.push(`/product/${encodeURIComponent(product.slug)}`);
    const body = urls.map((url) => `  <url><loc>${xmlEscape(base + url)}</loc></url>`).join('\n');
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`);
  });

  app.use(buildShopRouter(rt));
  app.use(buildAuthRouter(rt));
  app.use(buildCheckoutRouter(rt));
  app.use(buildAccountRouter(rt));
  app.use(buildChatRouter(rt));
  app.use('/admin', buildAdminRouter(rt));
  app.use('/docs', buildDocsRouter(rt));

  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Метод API не найден', code: 'not_found' });
    return next(new NotFoundError('Такой страницы нет — похоже, её съели зомби'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    const rawStatus = Number(error && (error.status || error.statusCode)) || 500;
    const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    if (status >= 500) console.error('[zombieshop] ошибка запроса:', error);
    if (res.headersSent) return next(error);
    const message = status >= 500 ? 'На сервере что-то отвалилось. Мы уже копаем.' : (error && error.message) || 'Ошибка запроса';
    if (req.path.startsWith('/api/') || wantsJson(req)) {
      return res.status(status).json({ ok: false, error: message, code: (error && error.code) || 'error' });
    }
    return res.status(status).render('error', {
      title: status === 404 ? 'Страница не найдена' : 'Что-то пошло не так',
      description: 'Ошибка на стороне ZombieShop',
      status, message,
      stack: status >= 500 && !isProd && error && error.stack ? String(error.stack) : null,
    });
  });

  return app;
}
