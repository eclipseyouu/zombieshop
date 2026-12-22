import { nowIso } from '../database/connection.js';

export class CartRepository {
  constructor(db) {
    this.db = db;
  }

  findByUser(userId) {
    return this.db.prepare('SELECT * FROM carts WHERE user_id = ?').get(userId) || null;
  }

  findBySession(sessionId) {
    return this.db.prepare('SELECT * FROM carts WHERE session_id = ?').get(sessionId) || null;
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM carts WHERE id = ?').get(id) || null;
  }

  create({ userId = null, sessionId = null }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO carts (user_id, session_id, promo_code, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)
    `).run(userId, sessionId, now, now);
    return this.findById(Number(info.lastInsertRowid));
  }

  setPromo(cartId, promoCode) {
    this.db.prepare('UPDATE carts SET promo_code = ?, updated_at = ? WHERE id = ?').run(promoCode, nowIso(), cartId);
  }

  getItems(cartId) {
    return this.db.prepare(`
      SELECT ci.id, ci.cart_id, ci.variant_id, ci.quantity, ci.created_at, ci.updated_at,
        v.title AS variant_title, v.variant_type, v.duration_months, v.nominal, v.price, v.old_price,
        v.stock, v.reserved, v.is_active AS variant_active, v.sort_order AS variant_sort_order,
        p.id AS product_id, p.slug AS product_slug, p.name AS product_name, p.is_active AS product_active,
        p.brand_key, p.brand_mark, p.color1, p.color2, p.watermark,
        c.name AS category_name, c.slug AS category_slug
      FROM cart_items ci
      JOIN product_variants v ON v.id = ci.variant_id
      JOIN products p ON p.id = v.product_id
      JOIN categories c ON c.id = p.category_id
      WHERE ci.cart_id = ? ORDER BY ci.id
    `).all(cartId);
  }

  getItem(cartId, itemId) {
    return this.db.prepare('SELECT * FROM cart_items WHERE cart_id = ? AND id = ?').get(cartId, itemId) || null;
  }

  findItemByVariant(cartId, variantId) {
    return this.db.prepare('SELECT * FROM cart_items WHERE cart_id = ? AND variant_id = ?').get(cartId, variantId) || null;
  }

  insertItem(cartId, variantId, quantity) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO cart_items (cart_id, variant_id, quantity, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
    `).run(cartId, variantId, quantity, now, now);
    this.touch(cartId);
    return Number(info.lastInsertRowid);
  }

  updateItemQuantity(itemId, quantity) {
    this.db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?').run(quantity, nowIso(), itemId);
  }

  deleteItem(itemId) {
    this.db.prepare('DELETE FROM cart_items WHERE id = ?').run(itemId);
  }

  deleteAllItems(cartId) {
    this.db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cartId);
  }

  deleteCart(cartId) {
    this.db.prepare('DELETE FROM carts WHERE id = ?').run(cartId);
  }

  touch(cartId) {
    this.db.prepare('UPDATE carts SET updated_at = ? WHERE id = ?').run(nowIso(), cartId);
  }

  countItems(cartId) {
    return this.db.prepare('SELECT COALESCE(SUM(quantity), 0) AS count FROM cart_items WHERE cart_id = ?').get(cartId).count;
  }
}
