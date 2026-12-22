import { nowIso } from '../database/connection.js';
import { AppError } from '../utils/errors.js';

export class FavoriteRepository {
  constructor(db) {
    this.db = db;
  }

  listProductIds({ userId = null, sessionId = null }) {
    if (userId) {
      return this.db.prepare('SELECT product_id FROM favorites WHERE user_id = ? ORDER BY id DESC').all(userId).map((r) => r.product_id);
    }
    if (!sessionId) return [];
    return this.db.prepare('SELECT product_id FROM favorites WHERE session_id = ? ORDER BY id DESC').all(sessionId).map((r) => r.product_id);
  }

  add({ userId = null, sessionId = null, productId }) {
    const now = nowIso();
    if (userId) {
      this.db.prepare('INSERT OR IGNORE INTO favorites (user_id, product_id, created_at) VALUES (?, ?, ?)').run(userId, productId, now);
    } else {
      this.db.prepare('INSERT OR IGNORE INTO favorites (session_id, product_id, created_at) VALUES (?, ?, ?)').run(sessionId, productId, now);
    }
  }

  remove({ userId = null, sessionId = null, productId }) {
    if (userId) {
      this.db.prepare('DELETE FROM favorites WHERE user_id = ? AND product_id = ?').run(userId, productId);
    } else {
      this.db.prepare('DELETE FROM favorites WHERE session_id = ? AND product_id = ?').run(sessionId, productId);
    }
  }

  has({ userId = null, sessionId = null, productId }) {
    if (userId) {
      return Boolean(this.db.prepare('SELECT 1 FROM favorites WHERE user_id = ? AND product_id = ?').get(userId, productId));
    }
    return Boolean(this.db.prepare('SELECT 1 FROM favorites WHERE session_id = ? AND product_id = ?').get(sessionId, productId));
  }

  mergeSessionToUser(sessionId, userId) {
    const rows = this.db.prepare('SELECT product_id FROM favorites WHERE session_id = ?').all(sessionId);
    const now = nowIso();
    for (const row of rows) {
      this.db.prepare('INSERT OR IGNORE INTO favorites (user_id, product_id, created_at) VALUES (?, ?, ?)').run(userId, row.product_id, now);
    }
    this.db.prepare('DELETE FROM favorites WHERE session_id = ?').run(sessionId);
  }

  count({ userId = null, sessionId = null }) {
    return this.listProductIds({ userId, sessionId }).length;
  }
}

export class FavoriteService {
  constructor(db, favoriteRepository, productRepository) {
    this.db = db;
    this.repo = favoriteRepository;
    this.products = productRepository;
  }

  actor(req) {
    return { userId: req.user?.id || null, sessionId: req.sessionId };
  }

  listIds(req) {
    return this.repo.listProductIds(this.actor(req));
  }

  count(req) {
    return this.repo.count(this.actor(req));
  }

  toggle(req, productId) {
    const product = this.products.getById(productId);
    if (!product || !product.is_active) throw new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);
    const actor = this.actor(req);
    if (this.repo.has({ ...actor, productId: product.id })) {
      this.repo.remove({ ...actor, productId: product.id });
      return { favorited: false };
    }
    this.repo.add({ ...actor, productId: product.id });
    return { favorited: true };
  }

  add(req, productId) {
    const product = this.products.getById(productId);
    if (!product || !product.is_active) throw new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);
    this.repo.add({ ...this.actor(req), productId: product.id });
    return { favorited: true };
  }

  remove(req, productId) {
    this.repo.remove({ ...this.actor(req), productId: Number(productId) });
    return { favorited: false };
  }

  mergeSessionToUser(sessionId, userId) {
    this.repo.mergeSessionToUser(sessionId, userId);
  }
}
