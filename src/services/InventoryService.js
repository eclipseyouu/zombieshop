import { nowIso } from '../database/connection.js';
import { AppError } from '../utils/errors.js';

export class InventoryService {
  constructor(db, { deliveryMode = 'demo' } = {}) {
    this.db = db;
    this.deliveryMode = deliveryMode;
  }

  getVariant(variantId) {
    return this.db.prepare(`
      SELECT v.*, p.name AS product_name, p.is_active AS product_active
      FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?
    `).get(variantId) || null;
  }

  available(variant) {
    return Math.max(0, variant.stock - variant.reserved);
  }

  countAvailableKeys(variantId) {
    return this.db.prepare("SELECT COUNT(*) AS count FROM inventory_keys WHERE variant_id = ? AND status = 'available'").get(variantId).count;
  }

  reserveForOrder(orderId, items, expiresAt, { skipInventoryKeys = false } = {}) {
    const now = nowIso();
    const insertReservation = this.db.prepare(`
      INSERT INTO inventory_reservations (order_id, variant_id, quantity, status, expires_at, created_at, updated_at)
      VALUES (?, ?, ?, 'active', ?, ?, ?)
    `);
    const incReserved = this.db.prepare('UPDATE product_variants SET reserved = reserved + ?, updated_at = ? WHERE id = ?');
    const reservationIds = [];
    for (const item of items) {
      const variant = this.getVariant(item.variantId);
      if (!variant || !variant.is_active || !variant.product_active) {
        throw new AppError('VARIANT_UNAVAILABLE', 'Выбранный тариф недоступен', 409);
      }
      const available = this.available(variant);
      if (available < item.quantity) {
        throw new AppError('INSUFFICIENT_STOCK', `Недостаточно товара «${variant.product_name}» (${variant.title}) в наличии`, 409);
      }
      if (!skipInventoryKeys && this.deliveryMode === 'inventory' && this.countAvailableKeys(variant.id) < item.quantity) {
        throw new AppError('INSUFFICIENT_STOCK', `Недостаточно цифровых ключей для «${variant.product_name}» (${variant.title})`, 409);
      }
      const existing = this.db.prepare(
        'SELECT id, status FROM inventory_reservations WHERE order_id = ? AND variant_id = ?'
      ).get(orderId, variant.id);
      if (existing && existing.status === 'fulfilled') {
        throw new AppError('RESERVATION_CONFLICT', 'Товар по этому заказу уже выдан', 409);
      }
      incReserved.run(item.quantity, now, variant.id);
      let reservationId;
      if (existing) {
        this.db.prepare(`
          UPDATE inventory_reservations SET quantity = ?, status = 'active', expires_at = ?, updated_at = ? WHERE id = ?
        `).run(item.quantity, expiresAt, now, existing.id);
        reservationId = existing.id;
      } else {
        const info = insertReservation.run(orderId, variant.id, item.quantity, expiresAt, now, now);
        reservationId = Number(info.lastInsertRowid);
      }
      reservationIds.push(reservationId);
      if (!skipInventoryKeys && this.deliveryMode === 'inventory') {
        this.reserveKeysForReservation(reservationId, variant.id, item.quantity, orderId);
      }
    }
    return reservationIds;
  }

  reserveKeysForReservation(reservationId, variantId, quantity, orderId) {
    const keys = this.db.prepare(`
      SELECT id FROM inventory_keys WHERE variant_id = ? AND status = 'available' ORDER BY id LIMIT ?
    `).all(variantId, quantity);
    if (keys.length < quantity) {
      throw new AppError('INSUFFICIENT_STOCK', 'Недостаточно цифровых ключей на складе', 409);
    }
    const now = nowIso();
    const update = this.db.prepare(`
      UPDATE inventory_keys SET status = 'reserved', reservation_id = ?, order_id = ?, updated_at = ? WHERE id = ?
    `);
    for (const key of keys) update.run(reservationId, orderId, now, key.id);
  }

  getActiveReservations(orderId) {
    return this.db.prepare(`
      SELECT * FROM inventory_reservations WHERE order_id = ? AND status = 'active' ORDER BY id
    `).all(orderId);
  }

  releaseOrderReservations(orderId) {
    const reservations = this.getActiveReservations(orderId);
    const now = nowIso();
    for (const reservation of reservations) {
      const variant = this.getVariant(reservation.variant_id);
      if (variant) {
        const nextReserved = Math.max(0, variant.reserved - reservation.quantity);
        this.db.prepare('UPDATE product_variants SET reserved = ?, updated_at = ? WHERE id = ?')
          .run(nextReserved, now, variant.id);
      }
      this.db.prepare(`
        UPDATE inventory_keys SET status = 'available', reservation_id = NULL, order_id = NULL, updated_at = ?
        WHERE reservation_id = ? AND status = 'reserved'
      `).run(now, reservation.id);
      this.db.prepare(`
        UPDATE inventory_reservations SET status = 'released', updated_at = ? WHERE id = ?
      `).run(now, reservation.id);
    }
    return reservations.length;
  }

  // Converts active reservations into sold stock during order fulfillment.
  // Late payments after reservation expiry are still honored (stock may go negative).
  consumeReservations(orderId) {
    const reservations = this.getActiveReservations(orderId);
    const now = nowIso();
    for (const reservation of reservations) {
      const variant = this.getVariant(reservation.variant_id);
      if (variant) {
        const nextReserved = Math.max(0, variant.reserved - reservation.quantity);
        this.db.prepare('UPDATE product_variants SET stock = stock - ?, reserved = ?, updated_at = ? WHERE id = ?')
          .run(reservation.quantity, nextReserved, now, variant.id);
      }
      this.db.prepare("UPDATE inventory_reservations SET status = 'fulfilled', updated_at = ? WHERE id = ?")
        .run(now, reservation.id);
    }
    return reservations;
  }

  // Used when a confirmed payment arrives after the reservation was already released.
  consumeWithoutReservation(variantId, quantity) {
    const now = nowIso();
    this.db.prepare('UPDATE product_variants SET stock = stock - ?, updated_at = ? WHERE id = ?')
      .run(quantity, now, variantId);
  }

  takeInventoryKeysForFulfillment(orderId, variantId, quantity) {
    const reservation = this.db.prepare(`
      SELECT * FROM inventory_reservations WHERE order_id = ? AND variant_id = ? AND status = 'fulfilled'
    `).get(orderId, variantId);
    let keys;
    if (reservation) {
      keys = this.db.prepare(`
        SELECT * FROM inventory_keys WHERE reservation_id = ? AND status = 'reserved' ORDER BY id LIMIT ?
      `).all(reservation.id, quantity);
    } else {
      keys = this.db.prepare(`
        SELECT * FROM inventory_keys WHERE variant_id = ? AND status = 'available' ORDER BY id LIMIT ?
      `).all(variantId, quantity);
    }
    if (keys.length < quantity) return null;
    const now = nowIso();
    const update = this.db.prepare(`
      UPDATE inventory_keys SET status = 'delivered', order_id = ?, delivered_at = ?, updated_at = ?, reservation_id = NULL WHERE id = ?
    `);
    for (const key of keys) update.run(orderId, now, now, key.id);
    return keys;
  }

  addInventoryKey(variantId, keyCode) {
    const now = nowIso();
    const variant = this.getVariant(variantId);
    if (!variant) throw new AppError('VARIANT_NOT_FOUND', 'Тариф не найден', 404);
    const existing = this.db.prepare('SELECT id FROM inventory_keys WHERE key_code = ?').get(keyCode);
    if (existing) throw new AppError('KEY_DUPLICATE', 'Такой ключ уже есть на складе', 409);
    const info = this.db.prepare(`
      INSERT INTO inventory_keys (variant_id, key_code, status, created_at, updated_at) VALUES (?, ?, 'available', ?, ?)
    `).run(variantId, keyCode, now, now);
    if (this.deliveryMode === 'inventory') {
      this.db.prepare('UPDATE product_variants SET stock = stock + 1, updated_at = ? WHERE id = ?').run(now, variantId);
    }
    return Number(info.lastInsertRowid);
  }

  listKeys({ variantId = null, status = '', limit = 200 } = {}) {
    const where = [];
    const params = [];
    if (variantId) { where.push('k.variant_id = ?'); params.push(variantId); }
    if (status) { where.push('k.status = ?'); params.push(status); }
    return this.db.prepare(`
      SELECT k.*, v.title AS variant_title, p.name AS product_name
      FROM inventory_keys k JOIN product_variants v ON v.id = k.variant_id JOIN products p ON p.id = v.product_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY k.id DESC LIMIT ?
    `).all(...params, limit);
  }

  countsByStatus() {
    return this.db.prepare('SELECT status, COUNT(*) AS count FROM inventory_keys GROUP BY status').all();
  }
}
