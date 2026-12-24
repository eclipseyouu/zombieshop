import { nowIso } from '../database/connection.js';
import { generateDeliveryCode } from '../utils/crypto.js';
import { AppError } from '../utils/errors.js';

export class DeliveryService {
  constructor(db, inventoryService, { deliveryMode = 'demo' } = {}) {
    this.db = db;
    this.inventory = inventoryService;
    this.deliveryMode = deliveryMode;
  }

  listByOrder(orderId) {
    return this.db.prepare(`
      SELECT d.*, oi.product_name, oi.variant_title, p.activation_instructions, p.slug AS product_slug
      FROM deliveries d
      JOIN order_items oi ON oi.id = d.order_item_id
      JOIN products p ON p.id = oi.product_id
      WHERE d.order_id = ? ORDER BY d.id
    `).all(orderId);
  }

  // Must be called inside a DB transaction. Returns { delivered, shortage }.
  fulfillOrder(orderId) {
    const order = this.db.prepare('SELECT id, is_test FROM orders WHERE id = ?').get(orderId);
    const isTest = Boolean(order?.is_test);
    const items = this.db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
    const now = nowIso();
    const activeReservations = this.inventory.getActiveReservations(orderId);
    const reservedVariantIds = new Set(activeReservations.map((r) => r.variant_id));
    if (isTest) {
      this.inventory.releaseOrderReservations(orderId);
    } else {
      this.inventory.consumeReservations(orderId);
    }

    const countExistingForItem = this.db.prepare('SELECT COUNT(*) AS count FROM deliveries WHERE order_item_id = ?');
    const insertDelivery = this.db.prepare(`
      INSERT INTO deliveries (order_id, order_item_id, variant_id, unit_index, key_code, inventory_key_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    // Determine which items still need units and whether inventory keys are sufficient
    // before consuming stock for late (unreserved) payments.
    const plan = [];
    let shortage = false;
    for (const item of items) {
      const already = countExistingForItem.get(item.id).count;
      const remaining = item.quantity - already;
      if (remaining <= 0) continue;
      const reserved = reservedVariantIds.has(item.variant_id);
      if (!reserved && this.deliveryMode === 'inventory' && !isTest) {
        const availableKeys = this.inventory.countAvailableKeys(item.variant_id);
        if (availableKeys < remaining) { shortage = true; continue; }
      }
      plan.push({ item, already, remaining, reserved });
    }

    for (const entry of plan) {
      const { item, already, remaining, reserved } = entry;
      if (!reserved && !isTest) this.inventory.consumeWithoutReservation(item.variant_id, remaining);

      if (this.deliveryMode === 'inventory' && !isTest) {
        const keys = this.inventory.takeInventoryKeysForFulfillment(orderId, item.variant_id, remaining);
        if (!keys || keys.length < remaining) { shortage = true; continue; }
        keys.forEach((key, index) => {
          insertDelivery.run(orderId, item.id, item.variant_id, already + index + 1, key.key_code, key.id, now);
        });
      } else {
        for (let unit = already + 1; unit <= item.quantity; unit += 1) {
          let inserted = false;
          for (let attempt = 0; attempt < 20 && !inserted; attempt += 1) {
            const code = generateDeliveryCode();
            try {
              insertDelivery.run(orderId, item.id, item.variant_id, unit, code, null, now);
              inserted = true;
            } catch (error) {
              if (!String(error.message).includes('UNIQUE')) throw error;
            }
          }
          if (!inserted) throw new AppError('DELIVERY_CODE_FAILED', 'Не удалось сгенерировать уникальный код', 500);
        }
      }
    }

    const delivered = this.db.prepare('SELECT COUNT(*) AS count FROM deliveries WHERE order_id = ?').get(orderId).count;
    return { delivered, shortage };
  }
}
