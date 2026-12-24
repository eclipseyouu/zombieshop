import { nowIso } from '../database/connection.js';

export class OrderRepository {
  constructor(db) {
    this.db = db;
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id) || null;
  }

  findByPublicId(publicId) {
    return this.db.prepare('SELECT * FROM orders WHERE public_id = ?').get(String(publicId || '')) || null;
  }

  findByOrderNumber(orderNumber) {
    return this.db.prepare('SELECT * FROM orders WHERE order_number = ?').get(String(orderNumber || '')) || null;
  }

  findByIdempotencyKey(key) {
    if (!key) return null;
    return this.db.prepare('SELECT * FROM orders WHERE idempotency_key = ?').get(key) || null;
  }

  create(data) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO orders (public_id, order_number, user_id, session_id, email, customer_name, status,
        subtotal, discount, total, currency, promo_code, payment_provider, payment_method, is_test, idempotency_key,
        reserve_expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RUB', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.publicId, data.orderNumber, data.userId ?? null, data.sessionId ?? null, data.email, data.customerName,
      data.status || 'created', data.subtotal, data.discount, data.total, data.promoCode ?? null,
      data.paymentProvider || 'zombiepay', data.paymentMethod ?? null, data.isTest ? 1 : 0,
      data.idempotencyKey ?? null, data.reserveExpiresAt ?? null, now, now
    );
    return this.findById(Number(info.lastInsertRowid));
  }

  setOrderNumber(id, orderNumber) {
    this.db.prepare('UPDATE orders SET order_number = ?, updated_at = ? WHERE id = ?').run(orderNumber, nowIso(), id);
  }

  insertItem(item) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO order_items (order_id, product_id, variant_id, product_name, product_slug, variant_title,
        unit_price, quantity, line_total, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.orderId, item.productId, item.variantId, item.productName, item.productSlug,
      item.variantTitle, item.unitPrice, item.quantity, item.lineTotal, now
    );
    return Number(info.lastInsertRowid);
  }

  getItems(orderId) {
    return this.db.prepare(`
      SELECT oi.*, p.brand_key, p.brand_mark, p.color1, p.color2, p.watermark, p.activation_instructions,
        p.activation_instructions, p.included, c.name AS category_name
      FROM order_items oi
      JOIN products p ON p.id = oi.product_id
      JOIN categories c ON c.id = p.category_id
      WHERE oi.order_id = ? ORDER BY oi.id
    `).all(orderId);
  }

  addHistory(orderId, status, comment = null) {
    this.db.prepare('INSERT INTO order_history (order_id, status, comment, created_at) VALUES (?, ?, ?, ?)')
      .run(orderId, status, comment, nowIso());
  }

  getHistory(orderId) {
    return this.db.prepare('SELECT * FROM order_history WHERE order_id = ? ORDER BY id').all(orderId);
  }

  updateStatus(id, status, extra = {}) {
    const fields = ['status = ?', 'updated_at = ?'];
    const params = [status, nowIso()];
    if (extra.paidAt !== undefined) { fields.push('paid_at = ?'); params.push(extra.paidAt); }
    if (extra.fulfilledAt !== undefined) { fields.push('fulfilled_at = ?'); params.push(extra.fulfilledAt); }
    if (extra.cancelledAt !== undefined) { fields.push('cancelled_at = ?'); params.push(extra.cancelledAt); }
    if (extra.paymentMethod !== undefined) { fields.push('payment_method = ?'); params.push(extra.paymentMethod); }
    if (extra.promoCode !== undefined) { fields.push('promo_code = ?'); params.push(extra.promoCode); }
    params.push(id);
    this.db.prepare(`UPDATE orders SET ${fields.join(', ')} WHERE id = ?`).run(...params);
  }

  updateTotals(id, { subtotal, discount, total, promoCode }) {
    this.db.prepare(`
      UPDATE orders SET subtotal = ?, discount = ?, total = ?, promo_code = ?, updated_at = ? WHERE id = ?
    `).run(subtotal, discount, total, promoCode ?? null, nowIso(), id);
  }

  setReserveExpiry(id, expiresAt) {
    this.db.prepare('UPDATE orders SET reserve_expires_at = ?, updated_at = ? WHERE id = ?').run(expiresAt, nowIso(), id);
  }

  listOverdue(now) {
    return this.db.prepare(`
      SELECT * FROM orders WHERE status IN ('created', 'pending', 'processing')
        AND reserve_expires_at IS NOT NULL AND reserve_expires_at < ? ORDER BY id
    `).all(now);
  }

  listPaidWithShortage() {
    return this.db.prepare(`
      SELECT o.*, (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi WHERE oi.order_id = o.id) AS total_units,
        (SELECT COUNT(*) FROM deliveries d WHERE d.order_id = o.id) AS delivered_units
      FROM orders o
      WHERE o.status = 'paid'
        AND (SELECT COUNT(*) FROM deliveries d WHERE d.order_id = o.id) <
            (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi WHERE oi.order_id = o.id)
      ORDER BY o.id
    `).all();
  }

  listByUser(userId, { limit = 100 } = {}) {
    return this.db.prepare(`
      SELECT o.*,
        (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items_count,
        (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi WHERE oi.order_id = o.id) AS units_count,
        (SELECT oi.product_name FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_product_name,
        (SELECT oi.product_slug FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_product_slug
      FROM orders o WHERE o.user_id = ? ORDER BY o.id DESC LIMIT ?
    `).all(userId, limit);
  }

  listBySession(sessionId, { limit = 100 } = {}) {
    return this.db.prepare(`
      SELECT o.*,
        (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items_count,
        (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi WHERE oi.order_id = o.id) AS units_count,
        (SELECT oi.product_name FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_product_name,
        (SELECT oi.product_slug FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_product_slug
      FROM orders o WHERE o.user_id IS NULL AND o.session_id = ? ORDER BY o.id DESC LIMIT ?
    `).all(sessionId, limit);
  }

  listAll({ status = '', q = '', limit = 200 } = {}) {
    const where = [];
    const params = [];
    if (status) { where.push('o.status = ?'); params.push(status); }
    if (q) {
      where.push('(o.order_number LIKE ? OR o.public_id LIKE ? OR o.email LIKE ? OR o.customer_name LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT o.*, u.name AS user_name,
        (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi WHERE oi.order_id = o.id) AS units_count,
        (SELECT COUNT(*) FROM deliveries d WHERE d.order_id = o.id) AS delivered_units
      FROM orders o LEFT JOIN users u ON u.id = o.user_id
      ${whereSql} ORDER BY o.id DESC LIMIT ?
    `).all(...params, limit);
  }

  stats() {
    const totals = this.db.prepare(`
      SELECT COUNT(*) AS orders_count,
        COALESCE(SUM(CASE WHEN status IN ('paid', 'fulfilled', 'refund_pending') THEN total ELSE 0 END), 0) AS revenue,
        COALESCE(SUM(CASE WHEN status IN ('paid', 'fulfilled', 'refund_pending') THEN 1 ELSE 0 END), 0) AS paid_orders,
        COALESCE(SUM(CASE WHEN status IN ('refunded') THEN 1 ELSE 0 END), 0) AS refunded_orders
      FROM orders WHERE is_test = 0
    `).get();
    const today = new Date().toISOString().slice(0, 10);
    const todayStats = this.db.prepare(`
      SELECT COUNT(*) AS orders_count,
        COALESCE(SUM(CASE WHEN status IN ('paid', 'fulfilled', 'refund_pending') THEN total ELSE 0 END), 0) AS revenue
      FROM orders WHERE is_test = 0 AND substr(created_at, 1, 10) = ?
    `).get(today);
    const byStatus = this.db.prepare('SELECT status, COUNT(*) AS count FROM orders WHERE is_test = 0 GROUP BY status').all();
    return { ...totals, todayOrders: todayStats.orders_count, todayRevenue: todayStats.revenue, byStatus };
  }

  revenueByDay(days = 14) {
    const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
    return this.db.prepare(`
      SELECT substr(paid_at, 1, 10) AS day, COUNT(*) AS orders_count, COALESCE(SUM(total), 0) AS revenue
      FROM orders WHERE paid_at IS NOT NULL AND is_test = 0 AND substr(paid_at, 1, 10) >= ? AND status IN ('paid', 'fulfilled', 'refund_pending', 'refunded')
      GROUP BY substr(paid_at, 1, 10) ORDER BY day
    `).all(since);
  }
}
