import { nowIso, isUniqueError } from '../db.js';
import { ValidationError, ForbiddenError } from '../lib/errors.js';

export function addReview(db, { productId, userId, rating, text }) {
  const cleanText = String(text || '').trim();
  const cleanRating = Number(rating);
  if (!Number.isInteger(cleanRating) || cleanRating < 1 || cleanRating > 5) {
    throw new ValidationError('Поставьте оценку от 1 до 5 звёзд', 'rating');
  }
  if (cleanText.length < 3) throw new ValidationError('Расскажите чуть подробнее — минимум 3 символа', 'text');
  if (cleanText.length > 1000) throw new ValidationError('Отзыв слишком длинный — максимум 1000 символов', 'text');

  const order = db.prepare(`
    SELECT o.id AS order_id FROM orders o JOIN order_items oi ON oi.order_id = o.id
    WHERE o.user_id = :userId AND oi.product_id = :productId AND o.status = 'paid'
      AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id AND r.product_id = :productId)
    ORDER BY o.paid_at DESC, o.id DESC LIMIT 1
  `).get({ userId, productId });
  if (!order) throw new ForbiddenError('Отзыв можно оставить только после покупки этого товара');

  try {
    const info = db.prepare(`
      INSERT INTO reviews (product_id, user_id, order_id, rating, text, status, created_at)
      VALUES (:productId, :userId, :orderId, :rating, :text, 'published', :createdAt)
    `).run({ productId, userId, orderId: order.order_id, rating: cleanRating, text: cleanText, createdAt: nowIso() });
    return db.prepare('SELECT * FROM reviews WHERE id = :id').get({ id: Number(info.lastInsertRowid) });
  } catch (error) {
    if (isUniqueError(error)) throw new ValidationError('Вы уже оставили отзыв на этот товар');
    throw error;
  }
}

export function createReviewsStore(db) {
  return {
    add: addReview,
    listByUser(userId) {
      return db.prepare(`
        SELECT r.*, p.title AS product_title, p.slug AS product_slug, p.cover AS product_cover
        FROM reviews r JOIN products p ON p.id = r.product_id
        WHERE r.user_id = :userId ORDER BY r.created_at DESC, r.id DESC
      `).all({ userId });
    },
  };
}
