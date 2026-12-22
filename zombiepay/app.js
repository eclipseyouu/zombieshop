import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { openDatabase } from '../src/database/connection.js';
import { createLogger } from '../src/utils/logger.js';
import { AppError } from '../src/utils/errors.js';
import { safeEqual } from '../src/utils/crypto.js';
import { rootDir } from '../src/config.js';
import { GatewayService, SCENARIOS, GATEWAY_PAYMENT_STATUSES } from './GatewayService.js';

export const GATEWAY_STATUS_LABELS = {
  pending: 'Ожидает оплаты',
  processing: 'Обрабатывается',
  succeeded: 'Оплачен',
  failed: 'Отклонён',
  cancelled: 'Отменён',
  expired: 'Истёк'
};

function applyGatewaySchema(db) {
  const schema = fs.readFileSync(path.join(rootDir, 'zombiepay/schema.sql'), 'utf8');
  db.exec(schema);
}

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function formatRub(kopecks) {
  const rub = Math.round(Number(kopecks || 0) / 100);
  return `${new Intl.NumberFormat('ru-RU').format(rub)} ₽`;
}

function safeJsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function statusDescription(payment) {
  switch (payment.status) {
    case 'succeeded': return 'Платёж успешно подтверждён банком. Магазин получит webhook и выдаст цифровой товар.';
    case 'failed': return payment.error_message || 'Банк отклонил платёж. Вернитесь в магазин и попробуйте оплатить снова.';
    case 'cancelled': return payment.error_message || 'Платёж отменён. Вернитесь в магазин, чтобы завершить оплату позже.';
    case 'expired': return payment.error_message || 'Срок оплаты истёк. Резерв товара в магазине будет снят.';
    case 'processing': return 'Банк обрабатывает платёж. Подтверждение придёт в магазин с задержкой.';
    default: return 'Выберите сценарий оплаты и нажмите кнопку. Реальные деньги не списываются.';
  }
}

export function createGatewayApp({ config, dbPath, logger = createLogger('zombiepay') } = {}) {
  const database = openDatabase(dbPath || config.zombiePay.databasePath);
  applyGatewaySchema(database);
  const service = new GatewayService({ db: database, config, logger });

  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(rootDir, 'zombiepay/views'));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '100kb' }));
  app.use('/gateway-static', express.static(path.join(rootDir, 'zombiepay/public')));
  app.get('/fonts/fonts.css', (req, res) => {
    res.type('text/css');
    res.sendFile(path.join(rootDir, 'public/css/fonts.css'));
  });
  app.use('/fonts', express.static(path.join(rootDir, 'public/fonts')));
  app.use('/images', express.static(path.join(rootDir, 'public/images')));

  app.locals.formatRub = formatRub;
  app.locals.statusLabels = GATEWAY_STATUS_LABELS;
  app.locals.scenarios = SCENARIOS;

  // ---------- Public pages ----------

  app.get('/', (req, res) => {
    const payments = service.listRecentPayments(20).map((p) => ({ ...p, amountLabel: formatRub(p.amount) }));
    const events = service.listRecentWebhookEvents(25);
    res.render('home', {
      title: 'ZombiePay — тестовый платёжный шлюз',
      stats: service.stats(),
      payments,
      events,
      baseUrl: service.baseUrl,
      configWebhookHint: config.zombiePay.webhookUrl
    });
  });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'zombiepay', time: new Date().toISOString() });
  });

  app.get('/checkout/:token', (req, res) => {
    const payment = service.getPaymentByToken(req.params.token);
    if (!payment) {
      return res.status(404).render('not-found', { title: 'Платёж не найден', baseUrl: service.baseUrl });
    }
    const view = {
      ...service.serializePayment(payment),
      token: payment.confirmation_token,
      scenario: payment.scenario,
      return_url: payment.return_url,
      redirect_url: service.redirectUrlFor(payment, payment.status),
      status_label: GATEWAY_STATUS_LABELS[payment.status] || payment.status,
      status_description: statusDescription(payment),
      amount_label: formatRub(payment.amount)
    };
    res.render('checkout', {
      title: `Оплата ${payment.shop_order_number} — ZombiePay`,
      payment: view,
      scenarios: SCENARIOS,
      gatewayData: safeJsonForHtml({
        token: payment.confirmation_token,
        status: payment.status,
        scenarios: Object.fromEntries(Object.entries(SCENARIOS).map(([key, v]) => [key, { title: v.title, description: v.description }])),
        amountLabel: view.amount_label
      })
    });
  });

  app.post('/checkout/:token/pay', asyncHandler(async (req, res) => {
    const result = service.applyCheckoutScenario(req.params.token, req.body || {});
    res.json({ success: true, ...result });
  }));

  app.post('/checkout/:token/cancel', asyncHandler(async (req, res) => {
    const result = service.cancelByToken(req.params.token);
    res.json({ success: true, ...result });
  }));

  app.get('/checkout/:token/status', (req, res) => {
    const payment = service.getPaymentByToken(req.params.token);
    if (!payment) return res.status(404).json({ error: { code: 'payment_not_found', message: 'Платёж не найден' } });
    res.json({
      success: true,
      status: payment.status,
      status_label: GATEWAY_STATUS_LABELS[payment.status] || payment.status,
      error_code: payment.error_code,
      error_message: payment.error_message,
      redirect_url: service.redirectUrlFor(payment, payment.status)
    });
  });

  // ---------- Merchant API ----------

  const api = express.Router();
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const secret = config.zombiePay.apiSecret;
    if (!secret) {
      return res.status(503).json({ error: { code: 'gateway_not_configured', message: 'ZOMBIEPAY_API_SECRET не настроен' } });
    }
    const header = String(req.headers.authorization || '');
    const match = /^Bearer\s+(.+)$/i.exec(header);
    const token = match ? match[1].trim() : '';
    if (!token || !safeEqual(token, secret)) {
      return res.status(401).json({ error: { code: 'unauthorized', message: 'Неверный или отсутствующий API-ключ' } });
    }
    next();
  });

  api.post('/payments', (req, res) => {
    const { payment, replayed } = service.createPayment(req.body || {}, req.headers['idempotency-key']);
    res.status(replayed ? 200 : 201).json(service.serializePayment(payment));
  });

  api.get('/payments/:id', (req, res) => {
    const payment = service.getPayment(req.params.id);
    res.json(service.serializePayment(payment));
  });

  api.post('/payments/:id/cancel', (req, res) => {
    const payment = service.cancelPayment(req.params.id);
    res.json(service.serializePayment(payment));
  });

  api.post('/payments/:id/refunds', (req, res) => {
    const { refund, replayed } = service.createRefund(req.params.id, req.body || {}, req.headers['idempotency-key']);
    res.status(replayed ? 200 : 201).json(service.serializeRefund(refund));
  });

  api.get('/payments/:id/refunds', (req, res) => {
    const refunds = service.listRefundsForPayment(req.params.id);
    res.json({ object: 'list', data: refunds.map((r) => service.serializeRefund(r)) });
  });

  app.use('/api/v1', api);

  app.use('/api', (req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Метод API не найден' } });
  });

  // Error handler
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const isApi = req.path.startsWith('/api') || req.path.startsWith('/checkout');
    if (error instanceof AppError) {
      if (isApi) {
        return res.status(error.status || 400).json({
          error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) }
        });
      }
      return res.status(error.status || 400).render('not-found', { title: 'Ошибка', message: error.message, baseUrl: service.baseUrl });
    }
    if (error?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'invalid_json', message: 'Некорректный JSON в теле запроса' } });
    }
    logger.error('gateway.unhandled_error', { error: String(error?.message || error), stack: error?.stack });
    if (isApi) return res.status(500).json({ error: { code: 'internal_error', message: 'Внутренняя ошибка платёжного шлюза' } });
    res.status(500).render('not-found', { title: 'Ошибка', message: 'Внутренняя ошибка платёжного шлюза', baseUrl: service.baseUrl });
  });

  return { app, service, db: database };
}

export { applyGatewaySchema, GATEWAY_PAYMENT_STATUSES };
