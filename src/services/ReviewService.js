import { nowIso } from '../database/connection.js';
import { AppError } from '../utils/errors.js';
import { sanitizeText } from '../utils/validation.js';

export class ReviewRepository {
  constructor(db) {
    this.db = db;
  }

  listPublished(productId) {
    return this.db.prepare(`
      SELECT r.*, u.name AS user_name FROM reviews r JOIN users u ON u.id = r.user_id
      WHERE r.product_id = ? AND r.status = 'published' ORDER BY r.created_at DESC, r.id DESC
    `).all(productId);
  }

  summary(productId) {
    return this.db.prepare(`
      SELECT COALESCE(AVG(rating), 0) AS avg_rating, COUNT(*) AS count
      FROM reviews WHERE product_id = ? AND status = 'published'
    `).get(productId);
  }

  findById(id) {
    return this.db.prepare('SELECT * FROM reviews WHERE id = ?').get(id) || null;
  }

  findByUserAndProduct(userId, productId) {
    return this.db.prepare('SELECT * FROM reviews WHERE user_id = ? AND product_id = ?').get(userId, productId) || null;
  }

  findPurchase(userId, productId) {
    return this.db.prepare(`
      SELECT o.id AS order_id, o.order_number FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      JOIN deliveries d ON d.order_item_id = oi.id
      WHERE o.user_id = ? AND oi.product_id = ? AND o.status IN ('fulfilled', 'refund_pending', 'paid')
      ORDER BY o.id DESC LIMIT 1
    `).get(userId, productId) || null;
  }

  create({ productId, userId, orderId, rating, text }) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO reviews (product_id, user_id, order_id, rating, text, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'published', ?, ?)
    `).run(productId, userId, orderId ?? null, rating, text, now, now);
    return this.findById(Number(info.lastInsertRowid));
  }

  update(id, { rating, text }) {
    this.db.prepare('UPDATE reviews SET rating = ?, text = ?, updated_at = ? WHERE id = ?').run(rating, text, nowIso(), id);
    return this.findById(id);
  }

  delete(id) {
    this.db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
  }

  setStatus(id, status) {
    this.db.prepare('UPDATE reviews SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), id);
  }

  listAll({ status = '' } = {}) {
    const where = status ? 'WHERE r.status = ?' : '';
    const params = status ? [status] : [];
    return this.db.prepare(`
      SELECT r.*, u.name AS user_name, u.email AS user_email, p.name AS product_name, o.order_number
      FROM reviews r JOIN users u ON u.id = r.user_id JOIN products p ON p.id = r.product_id
      LEFT JOIN orders o ON o.id = r.order_id
      ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT 300
    `).all(...params);
  }

  listByUser(userId) {
    return this.db.prepare(`
      SELECT r.*, p.name AS product_name, p.slug AS product_slug FROM reviews r
      JOIN products p ON p.id = r.product_id WHERE r.user_id = ? ORDER BY r.created_at DESC
    `).all(userId);
  }
}

export class ReviewService {
  constructor(db, reviewRepository) {
    this.db = db;
    this.repo = reviewRepository;
  }

  parseInput({ rating, text }) {
    const value = Number(rating);
    if (!Number.isInteger(value) || value < 1 || value > 5) {
      throw new AppError('INVALID_RATING', 'Оценка должна быть от 1 до 5', 400, { field: 'rating' });
    }
    const cleanText = sanitizeText(text, 2000);
    if (cleanText.length < 10) throw new AppError('REVIEW_TOO_SHORT', 'Текст отзыва должен содержать не менее 10 символов', 400, { field: 'text' });
    return { rating: value, text: cleanText };
  }

  listPublic(productId) {
    const summary = this.repo.summary(productId);
    return {
      items: this.repo.listPublished(productId),
      average: summary.count ? Math.round(summary.avg_rating * 10) / 10 : 0,
      count: summary.count
    };
  }

  canReview(userId, productId) {
    if (!userId) return { canReview: false, reason: 'AUTH_REQUIRED' };
    const existing = this.repo.findByUserAndProduct(userId, productId);
    if (existing) return { canReview: false, existingReview: existing, reason: 'ALREADY_REVIEWED' };
    const purchase = this.repo.findPurchase(userId, productId);
    if (!purchase) return { canReview: false, reason: 'PURCHASE_REQUIRED' };
    return { canReview: true, purchase };
  }

  create(userId, productId, input) {
    if (!userId) throw new AppError('AUTH_REQUIRED', 'Войдите, чтобы оставить отзыв', 401);
    const data = this.parseInput(input);
    const existing = this.repo.findByUserAndProduct(userId, productId);
    if (existing) throw new AppError('ALREADY_REVIEWED', 'Вы уже оставили отзыв на этот товар', 409);
    const purchase = this.repo.findPurchase(userId, productId);
    if (!purchase) throw new AppError('PURCHASE_REQUIRED', 'Оставить отзыв можно только после покупки товара', 403);
    return this.repo.create({ productId, userId, orderId: purchase.order_id, ...data });
  }

  update(userId, reviewId, input) {
    const review = this.repo.findById(reviewId);
    if (!review) throw new AppError('REVIEW_NOT_FOUND', 'Отзыв не найден', 404);
    if (review.user_id !== userId) throw new AppError('FORBIDDEN', 'Нельзя изменять чужой отзыв', 403);
    const data = this.parseInput(input);
    return this.repo.update(reviewId, data);
  }

  delete(userId, reviewId) {
    const review = this.repo.findById(reviewId);
    if (!review) throw new AppError('REVIEW_NOT_FOUND', 'Отзыв не найден', 404);
    if (review.user_id !== userId) throw new AppError('FORBIDDEN', 'Нельзя удалить чужой отзыв', 403);
    this.repo.delete(reviewId);
  }
}
