import { ValidationError } from '../lib/errors.js';
import { evaluatePromo } from './promo.js';

export const MAX_QTY = 10;

const VARIANT_SQL = `
SELECT v.*, p.title, p.slug, p.cover, p.is_active AS product_active
FROM product_variants v JOIN products p ON p.id = v.product_id
WHERE v.id = :id
`;

export function getCartMap(session) {
  if (!session.cart || typeof session.cart !== 'object' || Array.isArray(session.cart)) session.cart = {};
  return session.cart;
}

function loadVariant(db, variantId) {
  const id = Number(variantId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.prepare(VARIANT_SQL).get({ id }) || null;
}

export function addToCart(db, session, variantId, qty = 1) {
  const row = loadVariant(db, variantId);
  if (!row || !row.product_active) throw new ValidationError('Товар не найден или уже недоступен');
  if (row.stock <= 0) throw new ValidationError('Этого тарифа сейчас нет в наличии');
  const map = getCartMap(session);
  const key = String(row.id);
  const desired = (Number(map[key]) || 0) + Math.max(1, Number(qty) || 1);
  map[key] = Math.min(desired, MAX_QTY, row.stock);
  return map[key];
}

export function setCartQty(db, session, variantId, qty) {
  const row = loadVariant(db, variantId);
  if (!row) throw new ValidationError('Товар не найден');
  const map = getCartMap(session);
  const key = String(row.id);
  const wanted = Number(qty);
  if (!Number.isFinite(wanted) || wanted <= 0) {
    delete map[key];
    return 0;
  }
  if (row.stock <= 0) {
    delete map[key];
    return 0;
  }
  map[key] = Math.min(Math.floor(wanted), MAX_QTY, row.stock);
  return map[key] || 0;
}

export function removeFromCart(session, variantId) {
  const map = getCartMap(session);
  delete map[String(Number(variantId))];
}

export function clearCart(session) {
  session.cart = {};
  delete session.promoCode;
}

export function buildCart(db, session) {
  const map = getCartMap(session);
  const items = [];
  for (const key of Object.keys(map)) {
    const row = loadVariant(db, key);
    const qty = Number(map[key]) || 0;
    if (!row || !row.product_active || qty <= 0) {
      delete map[key];
      continue;
    }
    const clamped = Math.min(Math.floor(qty), MAX_QTY, row.stock);
    if (clamped <= 0) {
      delete map[key];
      continue;
    }
    if (clamped !== qty) map[key] = clamped;
    items.push({
      variantId: row.id,
      productId: row.product_id,
      productTitle: row.title,
      productSlug: row.slug,
      cover: row.cover,
      variantLabel: row.label,
      priceKopecks: row.price_kopecks,
      oldPriceKopecks: row.old_price_kopecks,
      qty: clamped,
      stock: row.stock,
      lineTotal: row.price_kopecks * clamped,
    });
  }
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const count = items.reduce((sum, item) => sum + item.qty, 0);
  let promo = { code: '', valid: false, discountKopecks: 0, promo: null, error: null };
  if (session.promoCode && items.length > 0) promo = evaluatePromo(db, session.promoCode, subtotal);
  const discount = promo.valid ? promo.discountKopecks : 0;
  return { items, subtotal, count, discount, total: Math.max(0, subtotal - discount), promo };
}
