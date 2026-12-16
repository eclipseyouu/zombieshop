const BASE_SELECT = `
SELECT p.*, c.slug AS category_slug, c.name AS category_name, c.accent AS category_accent,
  mv.label AS min_label, mv.price_kopecks AS min_price, mv.old_price_kopecks AS min_old_price, mv.stock AS min_stock,
  COALESCE((SELECT ROUND(AVG(r.rating), 2) FROM reviews r WHERE r.product_id = p.id AND r.status = 'published'), 0) AS rating,
  (SELECT COUNT(*) FROM reviews r WHERE r.product_id = p.id AND r.status = 'published') AS reviews_count
FROM products p
JOIN categories c ON c.id = p.category_id
JOIN product_variants mv ON mv.id = (
  SELECT v.id FROM product_variants v WHERE v.product_id = p.id ORDER BY v.price_kopecks ASC, v.id ASC LIMIT 1
)
`;

const SORTERS = {
  popular: (a, b) => (b.sales_count - a.sales_count) || (a.id - b.id),
  price_asc: (a, b) => (a.min_price - b.min_price) || (a.id - b.id),
  price_desc: (a, b) => (b.min_price - a.min_price) || (a.id - b.id),
  rating: (a, b) => (b.rating - a.rating) || (b.reviews_count - a.reviews_count),
  new: (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || (b.id - a.id),
};

export const SORT_OPTIONS = [
  { value: 'popular', label: 'По популярности' },
  { value: 'price_asc', label: 'Сначала дешёвые' },
  { value: 'price_desc', label: 'Сначала дорогие' },
  { value: 'rating', label: 'По рейтингу' },
  { value: 'new', label: 'Новинки' },
];

export function createProductsStore(db) {
  const activeStmt = db.prepare(`${BASE_SELECT} WHERE p.is_active = 1 ORDER BY p.id`);
  const bySlugStmt = db.prepare(`${BASE_SELECT} WHERE p.slug = :slug AND p.is_active = 1`);
  const byIdStmt = db.prepare(`${BASE_SELECT} WHERE p.id = :id`);
  const variantsStmt = db.prepare('SELECT * FROM product_variants WHERE product_id = :productId ORDER BY sort_order, id');
  const categoriesStmt = db.prepare('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.is_active = 1) AS products_count FROM categories c ORDER BY c.sort_order, c.id');
  const categoryBySlugStmt = db.prepare('SELECT * FROM categories WHERE slug = :slug');
  const relatedStmt = db.prepare(`${BASE_SELECT} WHERE p.is_active = 1 AND p.category_id = :categoryId AND p.id != :excludeId ORDER BY p.sales_count DESC LIMIT :limit`);
  const reviewsStmt = db.prepare(`SELECT r.*, u.name AS user_name, u.email AS user_email FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.product_id = :productId AND r.status = 'published' ORDER BY r.created_at DESC, r.id DESC`);
  const ratingRowsStmt = db.prepare("SELECT rating, COUNT(*) AS c FROM reviews WHERE product_id = :productId AND status = 'published' GROUP BY rating");

  function hydrate(row) {
    if (!row) return null;
    let whatYouGet = [];
    let howToGet = [];
    try { whatYouGet = JSON.parse(row.what_you_get); } catch { whatYouGet = []; }
    try { howToGet = JSON.parse(row.how_to_get); } catch { howToGet = []; }
    return { ...row, whatYouGet, howToGet };
  }

  return {
    list({ q = '', category = '', sort = 'popular', page = 1, perPage = 12 } = {}) {
      let items = activeStmt.all();
      if (category) items = items.filter((item) => item.category_slug === category);
      const query = String(q || '').trim().toLowerCase();
      if (query) {
        items = items.filter((item) => `${item.title} ${item.tagline} ${item.category_name}`.toLowerCase().includes(query));
      }
      items.sort(SORTERS[sort] || SORTERS.popular);
      const total = items.length;
      const safePerPage = Math.min(Math.max(Number(perPage) || 12, 1), 48);
      const totalPages = Math.max(1, Math.ceil(total / safePerPage));
      const safePage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
      const start = (safePage - 1) * safePerPage;
      return {
        items: items.slice(start, start + safePerPage),
        total, page: safePage, perPage: safePerPage, totalPages,
        sort: SORTERS[sort] ? sort : 'popular', q: String(q || ''), category,
      };
    },

    getBySlug(slug) {
      const row = bySlugStmt.get({ slug: String(slug || '') });
      if (!row) return null;
      const product = hydrate(row);
      product.variants = variantsStmt.all({ productId: product.id });
      return product;
    },

    getById(id) {
      const row = byIdStmt.get({ id });
      if (!row) return null;
      return hydrate(row);
    },

    getVariants(productId) {
      return variantsStmt.all({ productId });
    },

    getCategories() {
      return categoriesStmt.all();
    },

    getCategoryBySlug(slug) {
      return categoryBySlugStmt.get({ slug }) || null;
    },

    getRelated(product, limit = 4) {
      return relatedStmt.all({ categoryId: product.category_id, excludeId: product.id, limit });
    },

    getReviews(productId) {
      return reviewsStmt.all({ productId }).map((row) => ({
        ...row,
        author: row.user_name || String(row.user_email || 'purchaser').split('@')[0],
      }));
    },

    getRatingSummary(productId) {
      const rows = ratingRowsStmt.all({ productId });
      const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      let count = 0;
      let sum = 0;
      for (const row of rows) {
        distribution[row.rating] = Number(row.c);
        count += Number(row.c);
        sum += Number(row.c) * Number(row.rating);
      }
      return { count, average: count ? Math.round((sum / count) * 10) / 10 : 0, distribution };
    },

    getTopSellers(limit = 8) {
      return activeStmt.all().sort(SORTERS.popular).slice(0, limit);
    },

    getNewArrivals(limit = 8) {
      return activeStmt.all().sort(SORTERS.new).slice(0, limit);
    },
  };
}
