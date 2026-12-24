import { nowIso } from '../src/database/connection.js';
import { AppError } from '../src/utils/errors.js';
import { randomBase64Url, hmacSha256Hex } from '../src/utils/crypto.js';
import { sanitizeText, isValidEmail } from '../src/utils/validation.js';

export const SCENARIOS = {
  success: { title: 'Успешная оплата', description: 'Платёж подтверждается сразу, webhook payment.succeeded отправляется в магазин.' },
  declined: { title: 'Отказ банка', description: 'Платёж отклоняется банком (CARD_DECLINED), заказ получает статус failed.' },
  insufficient_funds: { title: 'Недостаточно средств', description: 'Банк отклоняет платёж из-за нехватки средств (INSUFFICIENT_FUNDS).' },
  cancelled: { title: 'Отмена пользователем', description: 'Платёж отменяется, в магазин уходит payment.cancelled.' },
  expired: { title: 'Истёк срок оплаты', description: 'Платёж помечается истёкшим, резерв товара должен освободиться.' },
  delayed: { title: 'Задержка подтверждения', description: 'Платёж обрабатывается банком и подтверждается с задержкой через webhook.' },
  duplicate_webhook: { title: 'Дубликат webhook', description: 'Оплата успешна, но одно и то же событие отправляется дважды — магазин должен обработать его один раз.' },
  retry_webhook: { title: 'Повтор webhook', description: 'Оплата успешна; первая доставка webhook подписана неверно и получает 401, повторная — валидная.' }
};

export const GATEWAY_PAYMENT_STATUSES = ['pending', 'processing', 'succeeded', 'failed', 'cancelled', 'expired'];

function gatewayError(code, message, status = 400, details = null) {
  return new AppError(code, message, status, details);
}

export class GatewayService {
  constructor({ db, config, logger, fetchImpl = fetch }) {
    this.db = db;
    this.config = config;
    this.gw = config.zombiePay;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.baseUrl = (this.gw.publicUrl || `http://localhost:${this.gw.port}`).replace(/\/+$/, '');
    this._ticking = false;
    this._scenarioKeys = Object.keys(SCENARIOS);
  }

  serializePayment(row) {
    if (!row) return null;
    let metadata = null;
    try { metadata = row.metadata ? JSON.parse(row.metadata) : null; } catch { metadata = null; }
    return {
      id: row.id,
      object: 'payment',
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      order_number: row.shop_order_number,
      description: row.description,
      payment_method: row.payment_method,
      error_code: row.error_code,
      error_message: row.error_message,
      metadata,
      confirmation_url: row.status === 'pending' ? `${this.baseUrl}/checkout/${row.confirmation_token}` : null,
      created_at: row.created_at,
      updated_at: row.updated_at,
      expires_at: row.expires_at,
      paid_at: row.paid_at,
      finalized_at: row.finalized_at
    };
  }

  serializeRefund(row) {
    if (!row) return null;
    return {
      id: row.id,
      object: 'refund',
      payment_id: row.payment_id,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      reason: row.reason,
      error_message: row.error_message,
      created_at: row.created_at,
      updated_at: row.updated_at,
      completed_at: row.completed_at
    };
  }

  getPaymentRow(id) {
    return this.db.prepare('SELECT * FROM gateway_payments WHERE id = ?').get(String(id || '')) || null;
  }

  getPayment(id) {
    const row = this.getPaymentRow(id);
    if (!row) throw gatewayError('payment_not_found', 'Платёж не найден', 404);
    return row;
  }

  getPaymentByToken(token) {
    return this.db.prepare('SELECT * FROM gateway_payments WHERE confirmation_token = ?').get(String(token || '')) || null;
  }

  createPayment(body = {}, idempotencyKey) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw gatewayError('idempotency_key_required', 'Заголовок Idempotency-Key обязателен', 400);
    if (key.length > 200) throw gatewayError('invalid_idempotency_key', 'Слишком длинный Idempotency-Key', 400);
    const existing = this.db.prepare('SELECT * FROM gateway_payments WHERE idempotency_key = ?').get(key);
    if (existing) return { payment: existing, replayed: true };
    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw gatewayError('invalid_amount', 'amount должен быть положительным целым числом в копейках', 400);
    const currency = String(body.currency || 'RUB').toUpperCase();
    if (currency !== 'RUB') throw gatewayError('invalid_currency', 'Поддерживается только RUB', 400);
    const orderNumber = sanitizeText(body.order_number, 120);
    if (!orderNumber) throw gatewayError('invalid_order_number', 'order_number обязателен', 400);
    const description = sanitizeText(body.description, 200);
    let returnUrl = null;
    if (body.return_url) {
      const raw = String(body.return_url);
      try {
        const url = new URL(raw);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol');
        returnUrl = url.toString();
      } catch {
        throw gatewayError('invalid_return_url', 'return_url должен быть корректным http(s) URL', 400);
      }
    }
    let metadata = null;
    if (body.metadata !== undefined && body.metadata !== null) {
      if (typeof body.metadata !== 'object' || Array.isArray(body.metadata)) {
        throw gatewayError('invalid_metadata', 'metadata должен быть объектом', 400);
      }
      metadata = JSON.stringify(body.metadata).slice(0, 4000);
    }
    const id = `pay_${randomBase64Url(12)}`;
    const token = randomBase64Url(24);
    const now = new Date();
    const nowStr = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.gw.tokenTtlMinutes * 60 * 1000).toISOString();
    this.db.prepare(`
      INSERT INTO gateway_payments (id, shop_order_number, shop_order_public_id, amount, currency, description, return_url,
        metadata, status, scenario, idempotency_key, confirmation_token, created_at, updated_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'success', ?, ?, ?, ?, ?)
    `).run(
      id, orderNumber, body.metadata?.order_public_id ? String(body.metadata.order_public_id) : null, amount, currency,
      description || null, returnUrl, metadata, key, token, nowStr, nowStr, expiresAt
    );
    if (this.logger) this.logger.info('gateway.payment_created', { paymentId: id, orderNumber, amount });
    return { payment: this.getPaymentRow(id), replayed: false };
  }

  finalizePayment(paymentId, status, { errorCode = null, errorMessage = null, paymentMethod = null } = {}) {
    const row = this.getPayment(paymentId);
    const now = nowIso();
    this.db.prepare(`
      UPDATE gateway_payments SET status = ?, error_code = ?, error_message = ?, payment_method = COALESCE(?, payment_method),
        paid_at = CASE WHEN ? = 'succeeded' THEN ? ELSE paid_at END, finalized_at = ?, updated_at = ?, finalize_at = NULL
      WHERE id = ?
    `).run(status, errorCode, errorMessage, paymentMethod, status, now, now, now, paymentId);
    return this.getPaymentRow(paymentId);
  }

  appendQuery(urlString, params) {
    try {
      const url = new URL(urlString);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
      return url.toString();
    } catch {
      return urlString || null;
    }
  }

  redirectUrlFor(payment, status) {
    if (!payment.return_url) return null;
    return this.appendQuery(payment.return_url, { payment_id: payment.id, status });
  }

  cancelPayment(id) {
    const payment = this.getPayment(id);
    if (payment.status === 'succeeded') throw gatewayError('payment_already_succeeded', 'Оплаченный платёж нельзя отменить', 409);
    if (payment.status === 'pending' || payment.status === 'processing') {
      const updated = this.finalizePayment(payment.id, 'cancelled', {
        errorCode: 'CANCELLED_BY_MERCHANT', errorMessage: 'Платёж отменён магазином'
      });
      this.enqueueWebhook(updated, 'payment.cancelled');
      return updated;
    }
    if (payment.status === 'cancelled') return payment;
    throw gatewayError('payment_not_cancellable', `Платёж в статусе ${payment.status} нельзя отменить`, 409);
  }

  scenarioOutcome(scenario) {
    switch (scenario) {
      case 'success': return { status: 'succeeded', event: 'payment.succeeded', paymentMethod: 'card' };
      case 'duplicate_webhook': return { status: 'succeeded', event: 'payment.succeeded', paymentMethod: 'card', duplicate: true };
      case 'retry_webhook': return { status: 'succeeded', event: 'payment.succeeded', paymentMethod: 'card' };
      case 'declined': return { status: 'failed', event: 'payment.failed', errorCode: 'CARD_DECLINED', errorMessage: 'Банк отклонил операцию. Проверьте данные карты или попробуйте другую карту.' };
      case 'insufficient_funds': return { status: 'failed', event: 'payment.failed', errorCode: 'INSUFFICIENT_FUNDS', errorMessage: 'Недостаточно средств на карте. Попробуйте другую карту.' };
      case 'cancelled': return { status: 'cancelled', event: 'payment.cancelled', errorCode: 'CANCELLED_BY_USER', errorMessage: 'Платёж отменён пользователем' };
      case 'expired': return { status: 'expired', event: 'payment.expired', errorCode: 'PAYMENT_EXPIRED', errorMessage: 'Срок оплаты истёк' };
      default: return null;
    }
  }

  applyCheckoutScenario(token, { scenario, cardLast4 } = {}) {
    const payment = this.getPaymentByToken(token);
    if (!payment) throw gatewayError('payment_not_found', 'Платёж не найден', 404);
    if (payment.status !== 'pending') {
      throw gatewayError('payment_not_pending', 'Платёж уже обработан', 409, { status: payment.status, redirect_url: this.redirectUrlFor(payment, payment.status) });
    }
    const chosen = scenario !== undefined && scenario !== null && scenario !== ''
      ? String(scenario)
      : (String(cardLast4 || '') === '0002' ? 'declined' : 'success');
    if (!this._scenarioKeys.includes(chosen)) throw gatewayError('invalid_scenario', 'Неизвестный сценарий оплаты', 400);

    if (chosen === 'delayed') {
      const now = new Date();
      const finalizeAt = new Date(now.getTime() + this.gw.delayedMs).toISOString();
      this.db.prepare(`
        UPDATE gateway_payments SET status = 'processing', scenario = 'delayed', payment_method = 'card', finalize_at = ?, updated_at = ? WHERE id = ?
      `).run(finalizeAt, now.toISOString(), payment.id);
      const updated = this.getPaymentRow(payment.id);
      if (this.logger) this.logger.info('gateway.payment_delayed', { paymentId: payment.id, finalizeAt });
      return {
        status: 'processing',
        pending: true,
        redirect_url: this.redirectUrlFor(updated, 'processing'),
        message: 'Банк обрабатывает платёж. Подтверждение придёт в магазин с задержкой.'
      };
    }

    const outcome = this.scenarioOutcome(chosen);
    this.db.prepare('UPDATE gateway_payments SET scenario = ? WHERE id = ?').run(chosen, payment.id);
    const updated = this.finalizePayment(payment.id, outcome.status, {
      errorCode: outcome.errorCode || null,
      errorMessage: outcome.errorMessage || null,
      paymentMethod: outcome.paymentMethod || 'card'
    });
    this.enqueueWebhook(updated, outcome.event, { duplicate: Boolean(outcome.duplicate) });
    if (this.logger) this.logger.info('gateway.payment_finalized', { paymentId: payment.id, scenario: chosen, status: outcome.status });
    return {
      status: updated.status,
      pending: false,
      redirect_url: this.redirectUrlFor(updated, updated.status),
      error_code: updated.error_code,
      error_message: updated.error_message
    };
  }

  cancelByToken(token) {
    const payment = this.getPaymentByToken(token);
    if (!payment) throw gatewayError('payment_not_found', 'Платёж не найден', 404);
    if (payment.status === 'pending' || payment.status === 'processing') {
      const updated = this.finalizePayment(payment.id, 'cancelled', {
        errorCode: 'CANCELLED_BY_USER', errorMessage: 'Платёж отменён пользователем'
      });
      this.enqueueWebhook(updated, 'payment.cancelled');
      return { status: updated.status, redirect_url: this.redirectUrlFor(updated, 'cancelled') };
    }
    return { status: payment.status, redirect_url: this.redirectUrlFor(payment, payment.status) };
  }

  enqueueWebhook(payment, type, { duplicate = false } = {}) {
    const eventId = `evt_${randomBase64Url(12)}`;
    const payload = JSON.stringify({
      id: eventId,
      type,
      created_at: nowIso(),
      data: { payment: this.serializePayment(payment) }
    });
    const now = nowIso();
    const insert = this.db.prepare(`
      INSERT INTO gateway_webhook_events (event_id, payment_id, type, payload, status, attempts, next_attempt_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)
    `);
    const rows = duplicate ? 2 : 1;
    for (let i = 0; i < rows; i += 1) insert.run(eventId, payment.id, type, payload, now, now, now);
    if (this.logger) this.logger.info('gateway.webhook_enqueued', { eventId, paymentId: payment.id, type, copies: rows });
    return eventId;
  }

  // ---------- Refunds ----------

  createRefund(paymentId, body = {}, idempotencyKey) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw gatewayError('idempotency_key_required', 'Заголовок Idempotency-Key обязателен', 400);
    const existing = this.db.prepare('SELECT * FROM gateway_refunds WHERE idempotency_key = ?').get(key);
    if (existing) {
      if (existing.payment_id !== paymentId) throw gatewayError('idempotency_conflict', 'Idempotency-Key уже использован для другого платежа', 409);
      return { refund: existing, replayed: true };
    }
    const payment = this.getPayment(paymentId);
    if (payment.status !== 'succeeded') {
      throw gatewayError('payment_not_refundable', `Возврат доступен только для успешного платежа (текущий статус: ${payment.status})`, 409);
    }
    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw gatewayError('invalid_amount', 'amount должен быть положительным целым числом в копейках', 400);
    if (amount > payment.amount) throw gatewayError('refund_amount_exceeded', 'Сумма возврата превышает сумму платежа', 400);
    const refunded = this.db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM gateway_refunds WHERE payment_id = ? AND status IN ('pending', 'succeeded')").get(payment.id).total;
    if (refunded + amount > payment.amount) throw gatewayError('refund_amount_exceeded', 'Сумма возвратов превышает сумму платежа', 400);
    const simulateFailure = Boolean(body.simulate_failure);
    const now = nowIso();
    const id = `ref_${randomBase64Url(12)}`;
    const status = simulateFailure ? 'failed' : 'succeeded';
    const errorMessage = simulateFailure ? 'Банк-эмитент отклонил возврат (тестовый сценарий)' : null;
    this.db.prepare(`
      INSERT INTO gateway_refunds (id, payment_id, amount, currency, reason, status, idempotency_key, error_message, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, payment.id, amount, payment.currency, sanitizeText(body.reason, 200) || null, status, key, errorMessage, now, now, status === 'succeeded' ? now : null);
    if (this.logger) {
      this.logger[status === 'succeeded' ? 'info' : 'warn']('gateway.refund_created', { refundId: id, paymentId: payment.id, amount, status });
    }
    return { refund: this.db.prepare('SELECT * FROM gateway_refunds WHERE id = ?').get(id), replayed: false };
  }

  listRefundsForPayment(paymentId) {
    this.getPayment(paymentId);
    return this.db.prepare('SELECT * FROM gateway_refunds WHERE payment_id = ? ORDER BY created_at DESC').all(paymentId);
  }

  // ---------- Webhook delivery + background worker ----------

  buildSignature(rawBody, timestamp, { invalid = false } = {}) {
    if (invalid) return 'invalid-signature';
    return hmacSha256Hex(this.gw.webhookSecret || '', `${timestamp}.${rawBody}`);
  }

  async deliverWebhookRow(row) {
    const payment = this.getPaymentRow(row.payment_id);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const forceInvalid = payment?.scenario === 'retry_webhook' && row.attempts === 0;
    const signature = this.buildSignature(row.payload, timestamp, { invalid: forceInvalid });
    const headers = {
      'Content-Type': 'application/json',
      'X-ZombiePay-Event-Id': row.event_id,
      'X-ZombiePay-Timestamp': timestamp,
      'X-ZombiePay-Signature': signature,
      'X-ZombiePay-Attempt': String(row.attempts + 1)
    };
    const attemptNumber = row.attempts + 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let statusCode = null;
    let errorMessage = null;
    let ok = false;
    try {
      const response = await this.fetchImpl(this.gw.webhookUrl, {
        method: 'POST', headers, body: row.payload, signal: controller.signal
      });
      statusCode = response.status;
      ok = response.ok;
      if (!ok) errorMessage = `Магазин ответил HTTP ${response.status}`;
    } catch (error) {
      errorMessage = error.name === 'AbortError' ? 'Таймаут доставки webhook' : String(error.message || error);
    } finally {
      clearTimeout(timer);
    }
    const now = new Date();
    const nowStr = now.toISOString();
    if (ok) {
      this.db.prepare(`
        UPDATE gateway_webhook_events SET status = 'delivered', attempts = ?, last_status_code = ?, last_error = NULL,
          delivered_at = ?, updated_at = ?, next_attempt_at = NULL WHERE id = ?
      `).run(attemptNumber, statusCode, nowStr, nowStr, row.id);
      if (this.logger) this.logger.info('gateway.webhook_delivered', { eventId: row.event_id, attempt: attemptNumber, statusCode, rowId: row.id });
      return true;
    }
    const delays = Array.isArray(this.gw.retryDelaysMs) && this.gw.retryDelaysMs.length ? this.gw.retryDelaysMs : [1000];
    const delay = delays[Math.min(row.attempts, delays.length - 1)];
    if (attemptNumber >= this.gw.maxAttempts) {
      this.db.prepare(`
        UPDATE gateway_webhook_events SET status = 'failed', attempts = ?, last_status_code = ?, last_error = ?,
          updated_at = ?, next_attempt_at = NULL WHERE id = ?
      `).run(attemptNumber, statusCode, errorMessage, nowStr, row.id);
      if (this.logger) this.logger.error('gateway.webhook_failed', { eventId: row.event_id, attempt: attemptNumber, statusCode, error: errorMessage, rowId: row.id });
      return false;
    }
    const nextAttempt = new Date(now.getTime() + delay).toISOString();
    this.db.prepare(`
      UPDATE gateway_webhook_events SET status = 'pending', attempts = ?, last_status_code = ?, last_error = ?,
        next_attempt_at = ?, updated_at = ? WHERE id = ?
    `).run(attemptNumber, statusCode, errorMessage, nextAttempt, nowStr, row.id);
    if (this.logger) this.logger.warn('gateway.webhook_retry_scheduled', { eventId: row.event_id, attempt: attemptNumber, statusCode, error: errorMessage, nextAttempt, rowId: row.id });
    return false;
  }

  async finalizeDelayedDue() {
    const now = nowIso();
    const due = this.db.prepare(`
      SELECT * FROM gateway_payments WHERE status = 'processing' AND scenario = 'delayed' AND finalize_at IS NOT NULL AND finalize_at <= ?
    `).all(now);
    for (const payment of due) {
      const updated = this.finalizePayment(payment.id, 'succeeded', { paymentMethod: 'card' });
      this.enqueueWebhook(updated, 'payment.succeeded');
      if (this.logger) this.logger.info('gateway.delayed_finalized', { paymentId: payment.id });
    }
    return due.length;
  }

  async expireDue() {
    const now = nowIso();
    const due = this.db.prepare(`
      SELECT * FROM gateway_payments WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?
    `).all(now);
    for (const payment of due) {
      const updated = this.finalizePayment(payment.id, 'expired', {
        errorCode: 'PAYMENT_EXPIRED', errorMessage: 'Срок оплаты истёк'
      });
      this.enqueueWebhook(updated, 'payment.expired');
      if (this.logger) this.logger.info('gateway.payment_auto_expired', { paymentId: payment.id });
    }
    return due.length;
  }

  async tick() {
    if (this._ticking) return;
    this._ticking = true;
    try {
      await this.finalizeDelayedDue();
      await this.expireDue();
      const now = nowIso();
      const due = this.db.prepare(`
        SELECT * FROM gateway_webhook_events WHERE status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
        ORDER BY id LIMIT 20
      `).all(now);
      for (const row of due) {
        const fresh = this.db.prepare('SELECT * FROM gateway_webhook_events WHERE id = ?').get(row.id);
        if (!fresh || fresh.status !== 'pending') continue;
        await this.deliverWebhookRow(fresh);
      }
    } finally {
      this._ticking = false;
    }
  }

  startWorker(intervalMs = 250) {
    const timer = setInterval(() => {
      this.tick().catch((error) => {
        if (this.logger) this.logger.error('gateway.worker_error', { error: String(error.message || error) });
      });
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.tick().catch(() => {});
    return () => clearInterval(timer);
  }

  // ---------- Dashboard helpers ----------

  listRecentPayments(limit = 25) {
    return this.db.prepare('SELECT * FROM gateway_payments ORDER BY created_at DESC LIMIT ?').all(limit);
  }

  listRecentWebhookEvents(limit = 30) {
    return this.db.prepare(`
      SELECT e.*, p.shop_order_number, p.scenario FROM gateway_webhook_events e
      JOIN gateway_payments p ON p.id = e.payment_id ORDER BY e.id DESC LIMIT ?
    `).all(limit);
  }

  stats() {
    const byStatus = this.db.prepare('SELECT status, COUNT(*) AS count FROM gateway_payments GROUP BY status').all();
    const webhooks = this.db.prepare('SELECT status, COUNT(*) AS count FROM gateway_webhook_events GROUP BY status').all();
    return {
      paymentsByStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.count])),
      webhooksByStatus: Object.fromEntries(webhooks.map((r) => [r.status, r.count]))
    };
  }
}
