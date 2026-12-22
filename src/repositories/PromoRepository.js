import { nowIso } from '../database/connection.js';
import { percentOf } from '../utils/money.js';

export class PromoRepository {
  constructor(db) {
    this.db = db;
  }

  findByCode(code) {
    return this.db.prepare('SELECT * FROM promo_codes WHERE code = ? COLLATE NOCASE').get(String(code || '').trim()) || null;
  }

  getById(id) {
    return this.db.prepare('SELECT * FROM promo_codes WHERE id = ?').get(id) || null;
  }

  listWithStats() {
    return this.db.prepare(`
      SELECT pc.*,
        (SELECT COUNT(*) FROM promo_usages u WHERE u.promo_code_id = pc.id AND u.status IN ('reserved', 'used')) AS active_usages,
        (SELECT COUNT(*) FROM promo_usages u WHERE u.promo_code_id = pc.id AND u.status = 'used') AS used_count,
        (SELECT COUNT(*) FROM promo_usages u WHERE u.promo_code_id = pc.id AND u.status = 'reserved') AS reserved_count,
        (SELECT COUNT(*) FROM promo_usages u WHERE u.promo_code_id = pc.id AND u.status = 'released') AS released_count,
        (SELECT COALESCE(SUM(u.discount_amount), 0) FROM promo_usages u WHERE u.promo_code_id = pc.id AND u.status = 'used') AS total_discount
      FROM promo_codes pc ORDER BY pc.id
    `).all();
  }

  countActiveUsages(promoId) {
    return this.db.prepare(`
      SELECT COUNT(*) AS count FROM promo_usages WHERE promo_code_id = ? AND status IN ('reserved', 'used')
    `).get(promoId).count;
  }

  countActiveUsagesForCustomer(promoId, { userId = null, email = '' } = {}) {
    return this.db.prepare(`
      SELECT COUNT(*) AS count FROM promo_usages
      WHERE promo_code_id = ? AND status IN ('reserved', 'used')
        AND ((user_id IS NOT NULL AND user_id = ?) OR lower(email) = lower(?))
    `).get(promoId, userId ?? -1, email || '').count;
  }

  create(data) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO promo_codes (code, discount_type, value, min_order_amount, starts_at, ends_at,
        max_uses, max_uses_per_user, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.code, data.discountType, data.value, data.minOrderAmount, data.startsAt, data.endsAt,
      data.maxUses, data.maxUsesPerUser, data.isActive ? 1 : 0, now, now
    );
    return Number(info.lastInsertRowid);
  }

  update(id, data) {
    this.db.prepare(`
      UPDATE promo_codes SET code = ?, discount_type = ?, value = ?, min_order_amount = ?, starts_at = ?, ends_at = ?,
        max_uses = ?, max_uses_per_user = ?, is_active = ?, updated_at = ? WHERE id = ?
    `).run(
      data.code, data.discountType, data.value, data.minOrderAmount, data.startsAt, data.endsAt,
      data.maxUses, data.maxUsesPerUser, data.isActive ? 1 : 0, nowIso(), id
    );
  }

  setActive(id, active) {
    this.db.prepare('UPDATE promo_codes SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, nowIso(), id);
  }

  listUsages(promoId) {
    return this.db.prepare(`
      SELECT u.*, o.order_number, o.status AS order_status FROM promo_usages u
      JOIN orders o ON o.id = u.order_id WHERE u.promo_code_id = ? ORDER BY u.id DESC LIMIT 100
    `).all(promoId);
  }

  createUsage({ promoId, orderId, userId, email, discountAmount }) {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO promo_usages (promo_code_id, order_id, user_id, email, discount_amount, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)
    `).run(promoId, orderId, userId ?? null, email, discountAmount, now, now);
  }

  setUsageStatus(orderId, status) {
    this.db.prepare('UPDATE promo_usages SET status = ?, updated_at = ? WHERE order_id = ?').run(status, nowIso(), orderId);
  }

  getUsageByOrder(orderId) {
    return this.db.prepare(`
      SELECT u.*, pc.code, pc.discount_type, pc.value FROM promo_usages u
      JOIN promo_codes pc ON pc.id = u.promo_code_id WHERE u.order_id = ?
    `).get(orderId) || null;
  }
}

export class PromoService {
  constructor(db, promoRepository) {
    this.db = db;
    this.repo = promoRepository;
  }

  normalizeCode(code) {
    return String(code || '').trim().toUpperCase();
  }

  describe(promo) {
    if (!promo) return '';
    const base = promo.discount_type === 'percent'
      ? `скидка ${promo.value}%`
      : `скидка ${Math.round(promo.value / 100)} ₽`;
    const min = promo.min_order_amount > 0
      ? ` на заказ от ${new Intl.NumberFormat('ru-RU').format(promo.min_order_amount / 100)} ₽`
      : '';
    return base + min;
  }

  calculateDiscount(promo, subtotal) {
    if (!promo) return 0;
    if (promo.discount_type === 'percent') return Math.min(subtotal, percentOf(subtotal, promo.value));
    return Math.min(subtotal, Math.max(0, promo.value));
  }

  validate(code, subtotal, { userId = null, email = '' } = {}) {
    const normalized = this.normalizeCode(code);
    if (!normalized) return { ok: false, error: 'EMPTY_PROMO', message: 'Введите промокод' };
    const promo = this.repo.findByCode(normalized);
    if (!promo) return { ok: false, error: 'PROMO_NOT_FOUND', message: 'Такого промокода нет' };
    if (!promo.is_active) return { ok: false, error: 'PROMO_INACTIVE', message: 'Промокод отключён' };
    const now = nowIso();
    if (promo.starts_at && promo.starts_at > now) {
      return { ok: false, error: 'PROMO_NOT_STARTED', message: 'Промокод ещё не начал действовать' };
    }
    if (promo.ends_at && promo.ends_at < now) {
      return { ok: false, error: 'PROMO_EXPIRED', message: 'Срок действия промокода истёк' };
    }
    if (subtotal < promo.min_order_amount) {
      const min = new Intl.NumberFormat('ru-RU').format(promo.min_order_amount / 100);
      return {
        ok: false, error: 'PROMO_MIN_AMOUNT', promo,
        message: `Минимальная сумма заказа для этого промокода — ${min} ₽`
      };
    }
    if (promo.max_uses !== null && promo.max_uses !== undefined) {
      const used = this.repo.countActiveUsages(promo.id);
      if (used >= promo.max_uses) {
        return { ok: false, error: 'PROMO_LIMIT_REACHED', message: 'Лимит применений промокода исчерпан' };
      }
    }
    if (promo.max_uses_per_user !== null && promo.max_uses_per_user !== undefined) {
      const usedByCustomer = this.repo.countActiveUsagesForCustomer(promo.id, { userId, email });
      if (usedByCustomer >= promo.max_uses_per_user) {
        return { ok: false, error: 'PROMO_USER_LIMIT', message: 'Вы уже использовали этот промокод' };
      }
    }
    const discount = this.calculateDiscount(promo, subtotal);
    return {
      ok: true, promo, code: promo.code, discount,
      message: 'Отличная добыча! Скидка активирована'
    };
  }

  getPublicPromo(code) {
    const promo = this.repo.findByCode(this.normalizeCode(code));
    if (!promo || !promo.is_active) return null;
    return { ...promo, description: this.describe(promo) };
  }

  markUsageUsed(orderId) {
    this.repo.setUsageStatus(orderId, 'used');
  }

  releaseUsage(orderId) {
    this.repo.setUsageStatus(orderId, 'released');
  }
}
