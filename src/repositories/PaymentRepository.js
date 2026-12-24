import { nowIso } from '../database/connection.js';

export class PaymentRepository {
  constructor(db) {
    this.db = db;
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM payments WHERE id = ?').get(id) || null;
  }

  findByProviderPaymentId(provider, providerPaymentId) {
    return this.db.prepare('SELECT * FROM payments WHERE provider = ? AND provider_payment_id = ?').get(provider, providerPaymentId) || null;
  }

  findByIdempotencyKey(key) {
    return this.db.prepare('SELECT * FROM payments WHERE idempotency_key = ?').get(key) || null;
  }

  listByOrder(orderId) {
    return this.db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC').all(orderId);
  }

  getLatestForOrder(orderId) {
    return this.db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(orderId) || null;
  }

  getSucceededForOrder(orderId) {
    return this.db.prepare("SELECT * FROM payments WHERE order_id = ? AND status = 'succeeded' ORDER BY id DESC LIMIT 1").get(orderId) || null;
  }

  create({ orderId, provider, providerPaymentId = null, idempotencyKey, amount, currency = 'RUB', status = 'created', confirmationUrl = null, isExceptional = false }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO payments (order_id, provider, provider_payment_id, idempotency_key, amount, currency, status,
        confirmation_url, is_exceptional, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(orderId, provider, providerPaymentId, idempotencyKey, amount, currency, status, confirmationUrl, isExceptional ? 1 : 0, now, now);
    return this.findById(Number(info.lastInsertRowid));
  }

  setProviderPaymentId(id, providerPaymentId) {
    this.db.prepare('UPDATE payments SET provider_payment_id = ?, updated_at = ? WHERE id = ?').run(providerPaymentId, nowIso(), id);
  }

  updateStatus(id, status, { errorCode = null, errorMessage = null, confirmationUrl = undefined, paidAt = undefined, providerPaymentId = undefined } = {}) {
    const fields = ['status = ?', 'updated_at = ?'];
    const params = [status, nowIso()];
    if (errorCode !== undefined) { fields.push('error_code = ?'); params.push(errorCode); }
    if (errorMessage !== undefined) { fields.push('error_message = ?'); params.push(errorMessage); }
    if (confirmationUrl !== undefined) { fields.push('confirmation_url = ?'); params.push(confirmationUrl); }
    if (paidAt !== undefined) { fields.push('paid_at = ?'); params.push(paidAt); }
    if (providerPaymentId !== undefined) { fields.push('provider_payment_id = ?'); params.push(providerPaymentId); }
    params.push(id);
    this.db.prepare(`UPDATE payments SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    return this.findById(id);
  }

  markPaid(id, providerPaymentId) {
    const now = nowIso();
    this.db.prepare(`
      UPDATE payments SET status = 'succeeded', provider_payment_id = ?, paid_at = ?, error_code = NULL, error_message = NULL, updated_at = ?
      WHERE id = ?
    `).run(providerPaymentId ?? null, now, now, id);
    return this.findById(id);
  }

  listRecent({ limit = 50 } = {}) {
    return this.db.prepare(`
      SELECT p.*, o.order_number, o.public_id AS order_public_id, o.email AS order_email, o.status AS order_status
      FROM payments p JOIN orders o ON o.id = p.order_id ORDER BY p.id DESC LIMIT ?
    `).all(limit);
  }

  stats() {
    const rows = this.db.prepare("SELECT status, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS amount FROM payments WHERE provider != 'test' GROUP BY status").all();
    const result = { total: 0, byStatus: {} };
    for (const row of rows) {
      result.byStatus[row.status] = { count: row.count, amount: row.amount };
      result.total += row.count;
    }
    return result;
  }
}

export class WebhookRepository {
  constructor(db) {
    this.db = db;
  }

  logEvent({ eventId, type, paymentId, orderNumber, provider = 'zombiepay', signatureValid, result, error = null, payload = null, attempts = 1, processedAt = null }) {
    const info = this.db.prepare(`
      INSERT INTO webhook_events (event_id, type, payment_id, order_number, provider, signature_valid, result, error, payload, attempts, received_at, processed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(eventId ?? null, type ?? null, paymentId ?? null, orderNumber ?? null, provider, signatureValid ? 1 : 0, result, error, payload, attempts, nowIso(), processedAt);
    return Number(info.lastInsertRowid);
  }

  isEventProcessed(eventId) {
    if (!eventId) return false;
    return Boolean(this.db.prepare('SELECT 1 FROM webhook_processed_events WHERE event_id = ?').get(eventId));
  }

  markEventProcessed(eventId, type) {
    if (!eventId) return;
    this.db.prepare('INSERT OR IGNORE INTO webhook_processed_events (event_id, type, processed_at) VALUES (?, ?, ?)').run(eventId, type || 'unknown', nowIso());
  }

  listRecent({ limit = 100, result = '', eventId = '' } = {}) {
    const where = [];
    const params = [];
    if (result) { where.push('result = ?'); params.push(result); }
    if (eventId) { where.push('event_id = ?'); params.push(eventId); }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM webhook_events ${whereSql} ORDER BY id DESC LIMIT ?`).all(...params, limit);
  }

  findEvent(eventId) {
    return this.db.prepare('SELECT * FROM webhook_events WHERE event_id = ? ORDER BY id DESC').all(eventId);
  }
}
