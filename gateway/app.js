import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { findScenario } from './scenarios.js';
import { amountObject, parseAmount } from './money.js';
import { renderCheckoutPage, buildReturnUrl } from './page.js';

const nowIso = () => new Date().toISOString();
const genId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;

export const GATEWAY_DEFAULTS = {
  apiKey: 'zshop_emulator_key',
  webhookSecret: 'zshop_emulator_secret',
  publicBaseUrl: 'http://localhost:4000',
  webhookUrl: 'http://localhost:3000/api/payments/webhook',
  webhookDelayMs: 700,
  webhookRetryDelaysMs: [500, 1500, 3000, 6000],
  webhookTimeoutMs: 3000,
  delayedWebhookMs: 4000,
  duplicateWebhookGapMs: 500,
  dataFile: null,
  fetchImpl: (url, init) => fetch(url, init),
  logger: null,
};

export function createGateway(initialSettings = {}) {
  const settings = { ...GATEWAY_DEFAULTS, ...initialSettings };
  const store = { payments: new Map(), refunds: new Map(), idempotency: new Map(), events: [] };

  function persist() {
    if (!settings.dataFile) return;
    try {
      fs.mkdirSync(path.dirname(path.resolve(settings.dataFile)), { recursive: true });
      fs.writeFileSync(settings.dataFile, JSON.stringify({
        payments: [...store.payments.values()],
        refunds: [...store.refunds.values()],
        idempotency: [...store.idempotency.entries()],
      }, null, 2));
    } catch (error) {
      settings.logger?.warn?.(`[gateway] persist failed: ${error.message}`);
    }
  }

  function loadPersisted() {
    if (!settings.dataFile || !fs.existsSync(settings.dataFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(settings.dataFile, 'utf8'));
      for (const item of raw.payments || []) store.payments.set(item.id, item);
      for (const item of raw.refunds || []) store.refunds.set(item.id, item);
      for (const entry of raw.idempotency || []) store.idempotency.set(entry[0], entry[1]);
    } catch (error) {
      settings.logger?.warn?.(`[gateway] load failed: ${error.message}`);
    }
  }
  loadPersisted();

  const publicBase = () => String(settings.publicBaseUrl).replace(/\/$/, '');

  function publicPayment(payment) {
    return {
      id: payment.id,
      status: payment.status,
      paid: payment.paid,
      amount: payment.amount,
      description: payment.description,
      metadata: payment.metadata || {},
      created_at: payment.created_at,
      captured_at: payment.captured_at,
      confirmation: { type: 'redirect', confirmation_url: `${publicBase()}/checkout/${payment.id}` },
      error_code: payment.error_code,
      error_message: payment.error_message,
      test: true,
      refunded_amount: amountObject(payment.refunded_kopecks || 0, payment.amount.currency),
    };
  }

  function publicRefund(refund) {
    return {
      id: refund.id,
      payment_id: refund.payment_id,
      status: refund.status,
      amount: refund.amount,
      reason: refund.reason,
      created_at: refund.created_at,
    };
  }

  function sign(secret, timestamp, rawBody) {
    return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  }

  async function dispatchEvent(event, state, attempt) {
    const rawBody = JSON.stringify(event);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'ZombiePay-Webhook/1.0',
      'X-Event-Id': event.event_id,
      'X-Timestamp': timestamp,
      'X-Signature': sign(settings.webhookSecret, timestamp, rawBody),
    };
    const info = { at: nowIso(), attempt: attempt + 1, status: null, error: null };
    try {
      const response = await settings.fetchImpl(settings.webhookUrl, {
        method: 'POST', headers, body: rawBody,
        signal: AbortSignal.timeout(settings.webhookTimeoutMs),
      });
      info.status = response.status;
      if (response.ok) {
        state.attempts.push(info);
        state.delivered = true;
        settings.logger?.info?.(`[gateway] webhook ${event.type} ${event.event_id} доставлен (${response.status})`);
        return;
      }
    } catch (error) {
      info.error = error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'timeout' : String(error?.message || error);
    }
    state.attempts.push(info);
    const retries = settings.webhookRetryDelaysMs || [];
    if (attempt < retries.length) {
      settings.logger?.warn?.(`[gateway] webhook ${event.type} ${event.event_id}: попытка ${attempt + 1} не удалась, повтор через ${retries[attempt]} мс`);
      setTimeout(() => dispatchEvent(event, state, attempt + 1), retries[attempt]);
    } else {
      settings.logger?.error?.(`[gateway] webhook ${event.type} ${event.event_id} не доставлен после ${attempt + 1} попыток`);
    }
  }

  function scheduleEvent(type, object, options = {}) {
    const event = { event_id: options.eventId || genId('evt'), type, created_at: nowIso(), object };
    const state = { event_id: event.event_id, type, created_at: nowIso(), attempts: [], delivered: false };
    store.events.push(state);
    const delay = options.delayMs == null ? settings.webhookDelayMs : options.delayMs;
    setTimeout(() => dispatchEvent(event, state, 0), Math.max(0, delay));
    return { event, state };
  }

  function cancelPayment(payment, code, message) {
    payment.status = 'canceled';
    payment.paid = false;
    payment.error_code = code;
    payment.error_message = message;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  function fail(res, status, code, message, param) {
    const error = { code, message };
    if (param) error.param = param;
    return res.status(status).json({ error });
  }

  function requireApiKey(req, res, next) {
    const provided = String(req.get('x-api-key') || '');
    const expected = String(settings.apiKey || '');
    const ok = provided.length === expected.length && expected.length > 0
      && crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    if (!ok) return fail(res, 401, 'unauthorized', 'Неверный или отсутствующий API-ключ в заголовке X-Api-Key');
    return next();
  }

  function idempotenceKey(req, res) {
    const key = String(req.get('idempotence-key') || '').trim();
    if (!key) {
      fail(res, 400, 'invalid_request', 'Заголовок Idempotence-Key обязателен', 'Idempotence-Key');
      return null;
    }
    if (key.length > 64) {
      fail(res, 400, 'invalid_request', 'Idempotence-Key не должен быть длиннее 64 символов', 'Idempotence-Key');
      return null;
    }
    return key;
  }

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'zombiepay-emulator', test_mode: true, time: nowIso() });
  });

  app.post('/api/payments', requireApiKey, (req, res) => {
    const key = idempotenceKey(req, res);
    if (!key) return undefined;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const amount = parseAmount(body.amount);
    if (!amount) return fail(res, 400, 'invalid_amount', 'Поле amount должно содержать value (положительная сумма, до 2 знаков) и currency=RUB', 'amount');
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (!description || description.length > 128) return fail(res, 400, 'invalid_request', 'Поле description обязательно (1–128 символов)', 'description');
    let returnUrl = null;
    try {
      const parsedUrl = new URL(body.return_url);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') throw new Error('bad protocol');
      returnUrl = parsedUrl.toString();
    } catch {
      return fail(res, 400, 'invalid_request', 'Поле return_url должно быть корректным http(s)-адресом', 'return_url');
    }
    let metadata = {};
    if (body.metadata != null) {
      if (typeof body.metadata !== 'object' || Array.isArray(body.metadata)) return fail(res, 400, 'invalid_request', 'metadata должен быть объектом', 'metadata');
      metadata = body.metadata;
      if (Object.keys(metadata).length > 10) return fail(res, 400, 'invalid_request', 'metadata: не более 10 ключей', 'metadata');
      for (const value of Object.values(metadata)) {
        if (!['string', 'number', 'boolean'].includes(typeof value)) return fail(res, 400, 'invalid_request', 'metadata: значения должны быть строками, числами или boolean', 'metadata');
      }
    }

    const fingerprint = JSON.stringify({ amount: amount.value, description, return_url: returnUrl, metadata });
    const idemStoreKey = `payment:${key}`;
    const existing = store.idempotency.get(idemStoreKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) return fail(res, 409, 'idempotence_key_conflict', 'Idempotence-Key уже использован с другими параметрами запроса');
      return res.status(200).json(publicPayment(store.payments.get(existing.resourceId)));
    }

    const record = {
      id: genId('pay'),
      status: 'pending',
      paid: false,
      amount: amountObject(amount.kopecks),
      amount_kopecks: amount.kopecks,
      description,
      metadata,
      return_url: returnUrl,
      created_at: nowIso(),
      captured_at: null,
      error_code: null,
      error_message: null,
      refunded_kopecks: 0,
    };
    store.payments.set(record.id, record);
    store.idempotency.set(idemStoreKey, { fingerprint, resourceId: record.id });
    persist();
    return res.status(200).json(publicPayment(record));
  });

  app.get('/api/payments/:id', requireApiKey, (req, res) => {
    const payment = store.payments.get(req.params.id);
    if (!payment) return fail(res, 404, 'not_found', 'Платёж не найден');
    return res.json(publicPayment(payment));
  });

  app.post('/api/refunds', requireApiKey, (req, res) => {
    const key = idempotenceKey(req, res);
    if (!key) return undefined;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const payment = typeof body.payment_id === 'string' ? store.payments.get(body.payment_id) : null;
    if (!payment) return fail(res, 404, 'not_found', 'Платёж для возврата не найден', 'payment_id');
    const amount = parseAmount(body.amount);
    if (!amount) return fail(res, 400, 'invalid_amount', 'Поле amount должно содержать value (положительная сумма, до 2 знаков) и currency=RUB', 'amount');
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 250) : null;

    const fingerprint = JSON.stringify({ payment_id: payment.id, amount: amount.value, reason });
    const idemStoreKey = `refund:${key}`;
    const existing = store.idempotency.get(idemStoreKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) return fail(res, 409, 'idempotence_key_conflict', 'Idempotence-Key уже использован с другими параметрами запроса');
      return res.status(200).json(publicRefund(store.refunds.get(existing.resourceId)));
    }

    if (payment.status !== 'succeeded') return fail(res, 409, 'invalid_state', 'Возврат возможен только для успешного платежа');
    if (amount.currency !== payment.amount.currency) return fail(res, 400, 'invalid_amount', 'Валюта возврата не совпадает с валютой платежа', 'amount');
    const remaining = payment.amount_kopecks - (payment.refunded_kopecks || 0);
    if (amount.kopecks > remaining) return fail(res, 400, 'invalid_amount', 'Сумма возврата превышает доступную к возврату', 'amount');

    const refund = {
      id: genId('ref'),
      payment_id: payment.id,
      status: 'succeeded',
      amount: amountObject(amount.kopecks),
      reason,
      created_at: nowIso(),
    };
    store.refunds.set(refund.id, refund);
    payment.refunded_kopecks = (payment.refunded_kopecks || 0) + amount.kopecks;
    store.idempotency.set(idemStoreKey, { fingerprint, resourceId: refund.id });
    persist();
    const view = publicRefund(refund);
    scheduleEvent('refund.succeeded', view);
    return res.status(200).json(view);
  });

  app.get('/api/refunds/:id', requireApiKey, (req, res) => {
    const refund = store.refunds.get(req.params.id);
    if (!refund) return fail(res, 404, 'not_found', 'Возврат не найден');
    return res.json(publicRefund(refund));
  });

  app.get('/checkout/:id', (req, res) => {
    const payment = store.payments.get(req.params.id);
    if (!payment) return res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><title>Платёж не найден</title><body style="font-family:sans-serif;padding:40px"><h1>404</h1><p>Платёж не найден в песочнице ZombiePay.</p>');
    const returnUrl = payment.return_url || publicBase();
    return res.type('html').send(renderCheckoutPage({ payment: publicPayment(payment), error: null, returnUrl }));
  });

  app.post('/checkout/:id', (req, res) => {
    const payment = store.payments.get(req.params.id);
    if (!payment) return res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><title>Платёж не найден</title><body style="font-family:sans-serif;padding:40px"><h1>404</h1><p>Платёж не найден в песочнице ZombiePay.</p>');
    const returnUrl = payment.return_url || publicBase();
    const action = req.body && req.body.action === 'cancel' ? 'cancel' : 'pay';

    if (payment.status !== 'pending') {
      return res.redirect(303, buildReturnUrl(returnUrl, payment.id, payment.status));
    }

    if (action === 'cancel') {
      cancelPayment(payment, 'canceled_by_user', 'Платёж отменён пользователем');
      persist();
      scheduleEvent('payment.canceled', publicPayment(payment));
      return res.redirect(303, buildReturnUrl(returnUrl, payment.id, payment.status));
    }

    const scenario = findScenario(req.body && req.body.card_number);
    if (!scenario) {
      return res.status(200).type('html').send(renderCheckoutPage({
        payment: publicPayment(payment),
        error: 'Карта не найдена в песочнице. Нажмите на одну из тестовых карт ниже — её номер подставится в форму.',
        returnUrl,
      }));
    }

    if (scenario.outcome === 'succeeded') {
      payment.status = 'succeeded';
      payment.paid = true;
      payment.captured_at = nowIso();
      payment.error_code = null;
      payment.error_message = null;
      persist();
      const view = publicPayment(payment);
      if (scenario.webhook === 'immediate') {
        scheduleEvent('payment.succeeded', view);
      } else if (scenario.webhook === 'delayed') {
        scheduleEvent('payment.succeeded', view, { delayMs: settings.webhookDelayMs + settings.delayedWebhookMs });
      } else if (scenario.webhook === 'duplicate') {
        const scheduled = scheduleEvent('payment.succeeded', view);
        setTimeout(() => dispatchEvent(scheduled.event, scheduled.state, 0), Math.max(0, settings.webhookDelayMs) + settings.duplicateWebhookGapMs);
      }
    } else {
      cancelPayment(payment, scenario.errorCode, scenario.errorMessage);
      persist();
      if (scenario.webhook !== 'none') {
        scheduleEvent('payment.canceled', publicPayment(payment));
      }
    }
    return res.redirect(303, buildReturnUrl(returnUrl, payment.id, payment.status));
  });

  app.use('/api', (req, res) => fail(res, 404, 'not_found', 'Метод API не найден'));
  app.get('/', (req, res) => res.type('html').send('<!doctype html><meta charset="utf-8"><title>ZombiePay Emulator</title><body style="font-family:sans-serif;background:#0b1020;color:#eef2ff;padding:40px"><h1>ZombiePay Emulator</h1><p>Тестовый платёжный шлюз ZombieShop. API: <code>/api/health</code>, <code>/api/payments</code>, <code>/api/refunds</code>.</p></body>'));

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (error && (error.type === 'entity.parse.failed' || error instanceof SyntaxError)) {
      return fail(res, 400, 'invalid_json', 'Тело запроса не является корректным JSON');
    }
    settings.logger?.error?.(`[gateway] internal error: ${error && error.stack ? error.stack : error}`);
    return fail(res, 500, 'internal_error', 'Внутренняя ошибка шлюза');
  });

  return { app, store, settings };
}
