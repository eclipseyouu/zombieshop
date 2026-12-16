import { nowIso, isUniqueError } from '../db.js';
import { ValidationError } from '../lib/errors.js';

export function createPromosStore(db) {
  return {
    list() {
      return db.prepare(`
        SELECT p.*, (SELECT COUNT(*) FROM orders o WHERE o.promo_code = p.code) AS orders_count
        FROM promo_codes p ORDER BY p.is_active DESC, p.id DESC
      `).all();
    },
    create({ code, discountType, value, minAmount = 0, maxUses = null, validUntil = null }) {
      const cleanCode = String(code || '').trim().toUpperCase().replace(/\s+/g, '');
      if (!/^[A-Z0-9_-]{3,24}$/.test(cleanCode)) throw new ValidationError('Код промокода: 3–24 символа, латиница, цифры, «_» или «-»', 'code');
      if (!['percent', 'fixed'].includes(discountType)) throw new ValidationError('Выберите тип скидки', 'discountType');
      const numValue = Number(value);
      if (!Number.isInteger(numValue) || numValue <= 0) throw new ValidationError('Значение скидки должно быть положительным целым числом', 'value');
      if (discountType === 'percent' && numValue > 90) throw new ValidationError('Скидка в процентах не может превышать 90%', 'value');
      const minKopecks = Math.max(0, Math.round(Number(minAmount) || 0) * 100);
      const maxUsesNum = maxUses === null || maxUses === '' || maxUses === undefined ? null : Number(maxUses);
      if (maxUsesNum !== null && (!Number.isInteger(maxUsesNum) || maxUsesNum <= 0)) throw new ValidationError('Лимит использований должен быть положительным целым числом или пустым', 'maxUses');
      const until = validUntil ? new Date(validUntil) : null;
      if (until && Number.isNaN(until.getTime())) throw new ValidationError('Некорректная дата окончания', 'validUntil');
      try {
        const info = db.prepare(`
          INSERT INTO promo_codes (code, discount_type, value, min_amount_kopecks, max_uses, used_count, valid_until, is_active, created_at)
          VALUES (:code, :discountType, :value, :minAmount, :maxUses, 0, :validUntil, 1, :createdAt)
        `).run({
          code: cleanCode, discountType, value: numValue, minAmount: minKopecks, maxUses: maxUsesNum,
          validUntil: until ? until.toISOString() : null, createdAt: nowIso(),
        });
        return db.prepare('SELECT * FROM promo_codes WHERE id = :id').get({ id: Number(info.lastInsertRowid) });
      } catch (error) {
        if (isUniqueError(error)) throw new ValidationError('Промокод с таким кодом уже существует', 'code');
        throw error;
      }
    },
    setActive(id, isActive) {
      db.prepare('UPDATE promo_codes SET is_active = :isActive WHERE id = :id').run({ id, isActive: isActive ? 1 : 0 });
      return db.prepare('SELECT * FROM promo_codes WHERE id = :id').get({ id }) || null;
    },
    remove(id) {
      db.prepare('DELETE FROM promo_codes WHERE id = :id').run({ id });
    },
  };
}
