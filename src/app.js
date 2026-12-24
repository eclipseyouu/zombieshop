import path from 'node:path';
import express from 'express';
import { createConfig, rootDir } from './config.js';
import { openDatabase } from './database/connection.js';
import { migrate } from './database/migrate.js';
import { seed } from './database/seed.js';
import { createLogger } from './utils/logger.js';
import { AppError, errorPayload } from './utils/errors.js';
import { formatRub, pluralRu, STATUS_LABELS, ORDER_STATUS_HINTS } from './utils/money.js';
import { securityHeaders } from './middleware/security.js';
import { flashMiddleware } from './middleware/flash.js';
import { createSessionMiddleware, createCsrfMiddleware, wantsJson } from './middleware/session.js';
import { ProductRepository } from './repositories/ProductRepository.js';
import { PromoRepository, PromoService } from './repositories/PromoRepository.js';
import { CartRepository } from './repositories/CartRepository.js';
import { UserRepository, SessionRepository } from './repositories/UserRepository.js';
import { OrderRepository } from './repositories/OrderRepository.js';
import { PaymentRepository, WebhookRepository } from './repositories/PaymentRepository.js';
import { RefundRepository } from './repositories/RefundRepository.js';
import { createProvider } from './payments/providers.js';
import { InventoryService } from './services/InventoryService.js';
import { DeliveryService } from './services/DeliveryService.js';
import { CartService } from './services/CartService.js';
import { AuthService } from './services/AuthService.js';
import { FavoriteRepository, FavoriteService } from './services/FavoriteService.js';
import { ReviewRepository, ReviewService } from './services/ReviewService.js';
import { SupportRepository, SupportService } from './services/SupportService.js';
import { OrderService } from './services/OrderService.js';
import { PaymentService } from './services/PaymentService.js';
import { RefundService } from './services/RefundService.js';
import { ProductService } from './services/ProductService.js';
import { AdminService } from './services/AdminService.js';
import { createPagesRouter, createHealthHandler } from './routes/pages.js';
import { createCartApiRouter, createCartPagesRouter } from './routes/cart.js';
import { createOrdersRouter } from './routes/orders.js';
import { createAuthRouter, createAccountRouter } from './routes/auth.js';
import { createSupportRouter } from './routes/support.js';
import { createAdminRouter } from './routes/admin.js';

const MONTHS_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())} ${MONTHS_RU[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export function buildServices({ db, config, logger }) {
  const productRepo = new ProductRepository(db);
  const promoRepo = new PromoRepository(db);
  const promoService = new PromoService(db, promoRepo);
  const cartRepo = new CartRepository(db);
  const userRepo = new UserRepository(db);
  const sessionsRepo = new SessionRepository(db);
  const orderRepo = new OrderRepository(db);
  const paymentsRepo = new PaymentRepository(db);
  const webhookRepo = new WebhookRepository(db);
  const refundRepo = new RefundRepository(db);
  const favoriteRepo = new FavoriteRepository(db);
  const reviewRepo = new ReviewRepository(db);
  const supportRepo = new SupportRepository(db);

  const productService = new ProductService(db, productRepo);
  const favoriteService = new FavoriteService(db, favoriteRepo, productRepo);
  const cartService = new CartService(db, cartRepo, promoService);
  const inventoryService = new InventoryService(db, { deliveryMode: config.deliveryMode });
  const deliveryService = new DeliveryService(db, inventoryService, { deliveryMode: config.deliveryMode });
  const orderService = new OrderService({
    db, orders: orderRepo, carts: cartService, promos: promoService,
    inventory: inventoryService, delivery: deliveryService, config
  });
  const authService = new AuthService({ db, users: userRepo, sessions: sessionsRepo, cartService, favoriteService, config });
  const reviewService = new ReviewService(db, reviewRepo);
  const supportService = new SupportService(db, supportRepo, orderRepo);

  const providers = {};
  try {
    const primary = createProvider(config.paymentProvider, config);
    providers[primary.name] = primary;
  } catch (error) {
    logger?.warn?.('payment.provider_unavailable', { provider: config.paymentProvider, error: error.message });
  }
  if (!providers.zombiepay) {
    try {
      const zp = createProvider('zombiepay', config);
      providers[zp.name] = zp;
    } catch (error) {
      logger?.warn?.('payment.provider_unavailable', { provider: 'zombiepay', error: error.message });
    }
  }
  if (config.paymentProvider === 'yookassa' || (config.yookassa.shopId && config.yookassa.secretKey)) {
    try {
      const yk = createProvider('yookassa', config);
      providers[yk.name] = yk;
    } catch (error) {
      logger?.warn?.('payment.provider_unavailable', { provider: 'yookassa', error: error.message });
    }
  }

  const paymentService = new PaymentService({
    db, paymentsRepo, ordersRepo: orderRepo, webhookRepo, refundRepo, orderService, providers, config, logger
  });
  orderService.setPaymentService(paymentService);
  const refundService = new RefundService({
    db, refundRepo, paymentsRepo, ordersRepo: orderRepo, orderService, paymentService, config, logger
  });
  authService.supportService = supportService;
  authService.orderService = orderService;

  const adminService = new AdminService({
    db, ordersRepo: orderRepo, usersRepo: userRepo, productsRepo: productRepo, paymentsRepo,
    webhookRepo, refundRepo, supportRepo, reviewRepo, sessionsRepo, inventoryService, productService, promoService, logger
  });

  return {
    config, db, logger,
    productRepo, productsRepo: productRepo, promoRepo, cartRepo, userRepo, usersRepo: userRepo, sessionsRepo,
    sessions: sessionsRepo, users: userRepo, orderRepo, ordersRepo: orderRepo, paymentsRepo, webhookRepo,
    refundRepo, favoriteRepo, reviewRepo, supportRepo,
    productService, products: productService, productServ: productService,
    promoService, cartService, inventoryService, deliveryService,
    orderService, orders: orderService, authService, favoriteService, favorites: favoriteService,
    reviewService, reviews: reviewService, supportService, paymentService, refundService, adminService
  };
}

export function createApp({ config = createConfig(), db: providedDb, logger = createLogger('zombieshop') } = {}) {
  const db = providedDb || openDatabase(config.databasePath);
  if (!providedDb) {
    migrate(db);
    if (config.autoSeed !== false) {
      try {
        seed(db);
      } catch (error) {
        logger.warn('seed.failed', { error: error.message });
      }
    }
  }
  const services = buildServices({ db, config, logger });
  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(rootDir, 'views'));

  app.locals.formatRub = formatRub;
  app.locals.pluralRu = pluralRu;
  app.locals.statusLabels = STATUS_LABELS;
  app.locals.orderHints = ORDER_STATUS_HINTS;
  app.locals.formatDateTime = formatDateTime;
  app.locals.formatDate = formatDate;
  app.locals.currentYear = new Date().getFullYear();
  app.locals.title = 'ZombieShop';
  app.locals.metaDescription = 'ZombieShop — цифровые товары с мгновенной выдачей.';
  app.locals.pageClass = '';
  app.locals.favIds = [];
  app.locals.flashes = [];
  app.locals.flash = null;
  app.locals.currentUser = null;
  app.locals.csrfToken = '';
  app.locals.indexingEnabled = Boolean(config.indexingEnabled);
  app.locals.deliveryMode = config.deliveryMode;
  app.locals.supportEnabled = Boolean(config.supportEnabled);
  app.locals.appUrl = config.appUrl;
  app.locals.zombiePayUrl = config.zombiePay.url;
  app.locals.paymentProvider = config.paymentProvider;

  app.use(securityHeaders({ config }));

  const publicDir = path.join(rootDir, 'public');
  app.use('/css', express.static(path.join(publicDir, 'css'), { maxAge: config.isProduction ? '7d' : 0 }));
  app.use('/js', express.static(path.join(publicDir, 'js'), { maxAge: config.isProduction ? '7d' : 0 }));
  app.use('/images', express.static(path.join(publicDir, 'images'), { maxAge: '14d' }));
  app.use('/fonts', express.static(path.join(publicDir, 'fonts'), { maxAge: '30d' }));
  app.use('/favicon', express.static(path.join(publicDir, 'favicon'), { maxAge: '7d' }));
  app.use('/favicon.ico', (req, res) => res.sendFile(path.join(publicDir, 'favicon', 'favicon.ico')));

  app.get('/health', createHealthHandler({ db, config }));

  // Payment gateway webhook: mounted BEFORE session and CSRF, receives the raw body for signature verification.
  app.post('/api/webhooks/zombiepay', express.json({
    limit: '1mb',
    type: ['application/json', 'application/*+json'],
    verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); }
  }), asyncHandler(async (req, res) => {
    const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {});
    const result = await services.paymentService.handleWebhook({
      rawBody,
      headers: req.headers,
      providerName: 'zombiepay'
    });
    res.status(result.statusCode).json(result.body);
  }));

  // YooKassa notifications are not HMAC-signed: the handler always verifies the payment through the API.
  app.post('/api/webhooks/yookassa', express.json({
    limit: '1mb',
    type: ['application/json', 'application/*+json'],
    verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); }
  }), asyncHandler(async (req, res) => {
    const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {});
    const result = await services.paymentService.handleYooKassaNotification({
      rawBody,
      headers: req.headers
    });
    res.status(result.statusCode).json(result.body);
  }));

  app.use(express.urlencoded({ extended: false, limit: '300kb' }));
  app.use(express.json({ limit: '300kb' }));

  app.use(flashMiddleware);
  app.use(createSessionMiddleware({
    authService: services.authService,
    users: services.userRepo,
    sessions: services.sessionsRepo,
    config
  }));
  app.use((req, res, next) => {
    try {
      const cart = req.user
        ? services.cartRepo.findByUser(req.user.id)
        : services.cartRepo.findBySession(req.sessionId);
      res.locals.cartCount = cart ? services.cartRepo.countItems(cart.id) : 0;
    } catch {
      res.locals.cartCount = 0;
    }
    try {
      res.locals.favCount = services.favoriteService.count(req);
    } catch {
      res.locals.favCount = 0;
    }
    next();
  });
  app.use(createCsrfMiddleware());

  app.use(createPagesRouter({ services, config }));
  app.use(createCartPagesRouter({ services }));
  app.use('/api', createCartApiRouter({ services }));
  app.use(createOrdersRouter({ services, config }));
  app.use(createAuthRouter({ services, config }));
  app.use(createAccountRouter({ services, config }));
  app.use(createSupportRouter({ services, config }));
  app.use(createAdminRouter({ services }));

  app.use((req, res, next) => {
    next(new AppError('NOT_FOUND', 'Страница не найдена', 404));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const isJsonParse = error?.type === 'entity.parse.failed';
    const isTooLarge = error?.type === 'entity.too.large';
    const isApp = error instanceof AppError || isJsonParse || isTooLarge;
    const status = isJsonParse ? 400 : (isTooLarge ? 413 : (isApp ? error.status : 500));
    const code = isJsonParse ? 'INVALID_JSON' : (isTooLarge ? 'PAYLOAD_TOO_LARGE' : (isApp ? error.code : 'INTERNAL_ERROR'));
    const message = isJsonParse
      ? 'Некорректный JSON в теле запроса'
      : (isTooLarge ? 'Слишком большое тело запроса'
        : (isApp ? error.message : 'Внутренняя ошибка сервера. Попробуйте позже.'));
    if (!isApp) {
      logger.error('request.failed', { method: req.method, path: req.originalUrl, error: error.stack || error.message });
    } else if (status >= 500) {
      logger.error('request.failed', { method: req.method, path: req.originalUrl, code, error: error.message });
    }
    if (wantsJson(req)) {
      return res.status(status).json(errorPayload(code, message, isApp ? error.details : null));
    }
    return res.status(status).render('error', {
      title: `Ошибка ${status} — ZombieShop`,
      metaDescription: message,
      status,
      code,
      message,
      details: isApp ? error.details : null,
      pageClass: 'page-error'
    });
  });

  return { app, db, services, config, logger };
}
