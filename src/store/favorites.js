import { nowIso } from '../db.js';

export function createFavoritesStore(db) {
  return {
    toggle(userId, productId) {
      const exists = db.prepare('SELECT 1 AS x FROM favorites WHERE user_id = :userId AND product_id = :productId').get({ userId, productId });
      if (exists) {
        db.prepare('DELETE FROM favorites WHERE user_id = :userId AND product_id = :productId').run({ userId, productId });
        return { favorited: false };
      }
      const product = db.prepare('SELECT 1 AS x FROM products WHERE id = :id AND is_active = 1').get({ id: productId });
      if (!product) return { favorited: false, notFound: true };
      db.prepare('INSERT INTO favorites (user_id, product_id, created_at) VALUES (:userId, :productId, :createdAt)').run({ userId, productId, createdAt: nowIso() });
      return { favorited: true };
    },
    list(userId) {
      return db.prepare(`
        SELECT p.*, c.slug AS category_slug, c.name AS category_name,
          (SELECT MIN(price_kopecks) FROM product_variants v WHERE v.product_id = p.id) AS min_price,
          (SELECT old_price_kopecks FROM product_variants v WHERE v.product_id = p.id ORDER BY price_kopecks ASC LIMIT 1) AS min_old_price,
          COALESCE((SELECT ROUND(AVG(r.rating), 2) FROM reviews r WHERE r.product_id = p.id AND r.status = 'published'), 0) AS rating,
          (SELECT COUNT(*) FROM reviews r WHERE r.product_id = p.id AND r.status = 'published') AS reviews_count,
          f.created_at AS favorited_at
        FROM favorites f JOIN products p ON p.id = f.product_id JOIN categories c ON c.id = p.category_id
        WHERE f.user_id = :userId AND p.is_active = 1 ORDER BY f.created_at DESC
      `).all({ userId });
    },
    ids(userId) {
      return new Set(db.prepare('SELECT product_id FROM favorites WHERE user_id = :userId').all({ userId }).map((row) => Number(row.product_id)));
    },
  };
}
