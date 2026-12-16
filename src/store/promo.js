import { formatPrice } from '../lib/format.js';

export function evaluatePromo(db, code, subtotalKopecks, now = new Date()) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return { code: '', valid: false, discountKopecks: 0, promo: null, error: 'Введите промокод' };
  const promo = db.prepare('SELECT * FROM promo_codes WHERE code = :code').get({ code: clean });
  if (!promo || !promo.is_active) {
    return { code: clean, valid: false, discountKopecks: 0, promo: null, error: 'Промокод не найден или уже не действует' };
  }
  if (promo.valid_until && new Date(promo.valid_until).getTime() < now.getTime()) {
    return { code: clean, valid: false, discountKopecks: 0, promo, error: 'Срок действия промокода истёк' };
  }
  if (promo.max_uses != null && promo.used_count >= promo.max_uses) {
    return { code: clean, valid: false, discountKopecks: 0, promo, error: 'Лимит использований промокода исчерпан' };
  }
  if (subtotalKopecks < promo.min_amount_kopecks) {
    return {
      code: clean, valid: false, discountKopecks: 0, promo,
      error: `Промокод действует при сумме заказа от ${formatPrice(promo.min_amount_kopecks)}`,
    };
  }
  let discount = promo.discount_type === 'percent'
    ? Math.round((subtotalKopecks * promo.value) / 100)
    : promo.value;
  discount = Math.max(0, Math.min(discount, subtotalKopecks));
  return { code: clean, valid: true, discountKopecks: discount, promo, error: null };
}
