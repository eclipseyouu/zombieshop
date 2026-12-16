import crypto from 'node:crypto';
import { transaction, nowIso } from '../db.js';
import { ValidationError } from '../lib/errors.js';
import { generateOrderPublicId, generateToken } from '../lib/codes.js';
import { evaluatePromo } from './promo.js';
import { MAX_QTY } from './cart.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LINE_SQL = `
SELECT v.*, p.title, p.slug, p.cover, p.is_active AS product_active
FROM product_variants v JOIN products p ON p.id = v.product_id
WHERE v.id = :id
`;

export function createOrder(db, { userId = null, email, name = null, items, promoCode = null }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(cleanEmail)) throw new ValidationError('Введите корректный e-mail — на него придут коды', 'email');
  if (!Array.isArray(items) || items.length === 0) throw new ValidationError('Корзина пуста — добавьте товары перед оформлением');

  return transaction(db, () => {
    const now = nowIso();
    const lines = [];
    for (const item of items) {
      const row = db.prepare(LINE_SQL).get({ id: Number(item.variantId) });
      const qty = Number(item.qty) || 0;
      if (!row || !row.product_active || qty <= 0) throw new ValidationError('Один из товаров в корзине больше недоступен — обновите корзину');
      if (qty > MAX_QTY) throw new ValidationError(`Нельзя купить больше ${MAX_QTY} шт. одного тарифа`);
      if (row.stock < qty) throw new ValidationError(`Недостаточно товара «${row.title}» (${row.label}): в наличии ${row.stock} шт.`);
      lines.push({ ...row, qty, lineTotal: row.price_kopecks * qty });
    }
    const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
    let discount = 0;
    let appliedPromo = null;
    if (promoCode) {
      const evaluated = evaluatePromo(db, promoCode, subtotal, new Date());
      if (!evaluated.valid) throw new ValidationError(`Промокод: ${evaluated.error}`, 'promo');
      discount = evaluated.discountKopecks;
      appliedPromo = evaluated.code;
    }
    const total = subtotal - discount;
    if (total <= 0) throw new ValidationError('Итоговая сумма заказа должна быть больше нуля');

    let publicId = generateOrderPublicId();
    const exists = db.prepare('SELECT 1 AS x FROM orders WHERE public_id = :publicId');
    for (let i = 0; i < 5 && exists.get({ publicId }); i += 1) publicId = generateOrderPublicId();
    const accessToken = generateToken(24);

    const info = db.prepare(`
      INSERT INTO orders (public_id, user_id, customer_email, customer_name, subtotal_kopecks, discount_kopecks, total_kopecks, promo_code, status, access_token, created_at, updated_at)
      VALUES (:publicId, :userId, :email, :name, :subtotal, :discount, :total, :promoCode, 'awaiting_payment', :accessToken, :createdAt, :updatedAt)
    `).run({
      publicId, userId, email: cleanEmail, name: name ? String(name).trim().slice(0, 80) || null : null,
      subtotal, discount, total, promoCode: appliedPromo, accessToken, createdAt: now, updatedAt: now,
    });
    const orderId = Number(info.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO order_items (order_id, product_id, variant_id, title, variant_label, cover, unit_price_kopecks, qty, total_kopecks)
      VALUES (:orderId, :productId, :variantId, :title, :variantLabel, :cover, :unitPrice, :qty, :total)
    `);
    for (const line of lines) {
      insertItem.run({
        orderId, productId: line.product_id, variantId: line.id, title: line.title, variantLabel: line.label,
        cover: line.cover, unitPrice: line.price_kopecks, qty: line.qty, total: line.lineTotal,
      });
    }
    if (appliedPromo) {
      db.prepare('UPDATE promo_codes SET used_count = used_count + 1 WHERE code = :code').run({ code: appliedPromo });
    }
    return db.prepare('SELECT * FROM orders WHERE id = :id').get({ id: orderId });
  });
}

export function createOrdersStore(db) {
  const byPublicId = db.prepare('SELECT * FROM orders WHERE public_id = :publicId');
  const byId = db.prepare('SELECT * FROM orders WHERE id = :id');
  const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id = :orderId ORDER BY id');
  const keysStmt = db.prepare('SELECT * FROM order_item_keys WHERE order_item_id = :orderItemId ORDER BY id');
  const paymentsStmt = db.prepare('SELECT * FROM payments WHERE order_id = :orderId ORDER BY id');
  const refundsStmt = db.prepare('SELECT * FROM refunds WHERE order_id = :orderId ORDER BY id');
  const returnsStmt = db.prepare('SELECT * FROM return_requests WHERE order_id = :orderId ORDER BY id DESC');
  const eventsStmt = db.prepare('SELECT * FROM webhook_events WHERE provider = :provider AND (gateway_payment_id = :paymentId OR gateway_refund_id = :refundId) ORDER BY id DESC LIMIT 20');

  function hasAccess(order, { user = null, token = null } = {}) {
    if (!order) return false;
    if (token && order.access_token && String(token) === order.access_token) return true;
    if (user && order.user_id && Number(order.user_id) === Number(user.id)) return true;
    return false;
  }

  return {
    create: createOrder,
    getByPublicId(publicId) {
      return byPublicId.get({ publicId: String(publicId || '') }) || null;
    },
    getById(id) {
      return byId.get({ id }) || null;
    },
    hasAccess,
    getDetails(orderId, { provider = null } = {}) {
      const order = byId.get({ id: orderId });
      if (!order) return null;
      const items = itemsStmt.all({ orderId }).map((item) => ({
        ...item,
        keys: keysStmt.all({ orderItemId: item.id }),
      }));
      const payments = paymentsStmt.all({ orderId });
      const refunds = refundsStmt.all({ orderId });
      const events = [];
      if (provider) {
        for (const payment of payments) {
          if (!payment.gateway_payment_id) continue;
          for (const event of eventsStmt.all({ provider, paymentId: payment.gateway_payment_id, refundId: '__none__' })) events.push(event);
        }
        for (const refund of refunds) {
          if (!refund.gateway_refund_id) continue;
          for (const event of eventsStmt.all({ provider, paymentId: '__none__', refundId: refund.gateway_refund_id })) events.push(event);
        }
        events.sort((a, b) => b.id - a.id);
      }
      return {
        order,
        items,
        payments,
        refunds,
        returnRequests: returnsStmt.all({ orderId }),
        events,
      };
    },
    listByUser(userId) {
      const rows = db.prepare(`
        SELECT o.*, (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items_count,
          (SELECT oi.title FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_title,
          (SELECT oi.cover FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) AS first_cover
        FROM orders o WHERE o.user_id = :userId ORDER BY o.created_at DESC, o.id DESC
      `).all({ userId });
      return rows;
    },
    listAll({ status = '', limit = 150 } = {}) {
      const rows = db.prepare(`
        SELECT o.*, (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items_count,
          COALESCE((SELECT SUM(oi.qty) FROM order_items oi WHERE oi.order_id = o.id), 0) AS units_count
        FROM orders o ORDER BY o.created_at DESC, o.id DESC LIMIT :limit
      `).all({ limit });
      if (status) return rows.filter((row) => row.status === status);
      return rows;
    },
    findReviewableOrder(userId, productId) {
      return db.prepare(`
        SELECT o.id AS order_id FROM orders o
        JOIN order_items oi ON oi.order_id = o.id
        WHERE o.user_id = :userId AND oi.product_id = :productId AND o.status = 'paid'
          AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id AND r.product_id = :productId)
        ORDER BY o.paid_at DESC, o.id DESC LIMIT 1
      `).get({ userId, productId }) || null;
    },
    hasPurchased(userId, productId) {
      return Boolean(db.prepare(`
        SELECT 1 AS x FROM orders o JOIN order_items oi ON oi.order_id = o.id
        WHERE o.user_id = :userId AND oi.product_id = :productId AND o.status = 'paid' LIMIT 1
      `).get({ userId, productId }));
    },
  };
}

export function safeTokenEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}
