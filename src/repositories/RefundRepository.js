import { nowIso } from '../database/connection.js';

export class RefundRepository {
  constructor(db) {
    this.db = db;
  }

  createRequest({ orderId, userId = null, email, reasonCode, comment = null }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO refund_requests (order_id, user_id, email, reason_code, comment, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?)
    `).run(orderId, userId, email, reasonCode, comment, now);
    return this.getRequestById(Number(info.lastInsertRowid));
  }

  getRequestById(id) {
    return this.db.prepare(`
      SELECT rr.*, o.order_number, o.public_id AS order_public_id, o.total AS order_total, o.status AS order_status,
        o.email AS order_email, u.name AS user_name, a.name AS resolved_by_name
      FROM refund_requests rr
      JOIN orders o ON o.id = rr.order_id
      LEFT JOIN users u ON u.id = rr.user_id
      LEFT JOIN users a ON a.id = rr.resolved_by
      WHERE rr.id = ?
    `).get(id) || null;
  }

  getPendingForOrder(orderId) {
    return this.db.prepare("SELECT * FROM refund_requests WHERE order_id = ? AND status = 'pending'").get(orderId) || null;
  }

  getLatestForOrder(orderId) {
    return this.db.prepare('SELECT * FROM refund_requests WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(orderId) || null;
  }

  listRequests({ status = '' } = {}) {
    const where = status ? 'WHERE rr.status = ?' : '';
    const params = status ? [status] : [];
    return this.db.prepare(`
      SELECT rr.*, o.order_number, o.public_id AS order_public_id, o.total AS order_total, o.status AS order_status,
        u.name AS user_name, u.email AS user_email, a.name AS resolved_by_name
      FROM refund_requests rr
      JOIN orders o ON o.id = rr.order_id
      LEFT JOIN users u ON u.id = rr.user_id
      LEFT JOIN users a ON a.id = rr.resolved_by
      ${where} ORDER BY rr.status = 'pending' DESC, rr.id DESC LIMIT 300
    `).all(...params);
  }

  resolveRequest(id, { status, adminComment = null, resolvedBy = null }) {
    const now = nowIso();
    this.db.prepare(`
      UPDATE refund_requests SET status = ?, admin_comment = ?, resolved_at = ?, resolved_by = ? WHERE id = ?
    `).run(status, adminComment, now, resolvedBy, id);
    return this.getRequestById(id);
  }

  createRefund({ refundRequestId = null, orderId, paymentId, provider, providerRefundId = null, idempotencyKey, amount, currency = 'RUB', status = 'pending', reason = null, createdBy = null, errorMessage = null }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO refunds (refund_request_id, order_id, payment_id, provider, provider_refund_id, idempotency_key,
        amount, currency, status, reason, error_message, created_by, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      refundRequestId, orderId, paymentId, provider, providerRefundId, idempotencyKey, amount, currency,
      status, reason, errorMessage, createdBy, now, now, status === 'succeeded' ? now : null
    );
    return this.getRefundById(Number(info.lastInsertRowid));
  }

  getRefundById(id) {
    return this.db.prepare(`
      SELECT r.*, o.order_number, o.public_id AS order_public_id, u.name AS created_by_name
      FROM refunds r JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.created_by WHERE r.id = ?
    `).get(id) || null;
  }

  getRefundByIdempotencyKey(key) {
    return this.db.prepare('SELECT * FROM refunds WHERE idempotency_key = ?').get(key) || null;
  }

  listRefundsForOrder(orderId) {
    return this.db.prepare('SELECT * FROM refunds WHERE order_id = ? ORDER BY id DESC').all(orderId);
  }

  listRefunds({ status = '' } = {}) {
    const where = status ? 'WHERE r.status = ?' : '';
    const params = status ? [status] : [];
    return this.db.prepare(`
      SELECT r.*, o.order_number, o.public_id AS order_public_id, u.name AS created_by_name
      FROM refunds r JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.created_by
      ${where} ORDER BY r.id DESC LIMIT 300
    `).all(...params);
  }

  updateRefundStatus(id, status, { providerRefundId = undefined, errorMessage = undefined } = {}) {
    const now = nowIso();
    const fields = ['status = ?', 'updated_at = ?'];
    const params = [status, now];
    if (providerRefundId !== undefined) { fields.push('provider_refund_id = ?'); params.push(providerRefundId); }
    if (errorMessage !== undefined) { fields.push('error_message = ?'); params.push(errorMessage); }
    if (status === 'succeeded') { fields.push('completed_at = ?'); params.push(now); }
    params.push(id);
    this.db.prepare(`UPDATE refunds SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    return this.getRefundById(id);
  }
}
