import { nowIso } from '../database/connection.js';
import { normalizeSearch } from '../utils/validation.js';

const PRODUCT_SELECT = `
  SELECT p.*, c.slug AS category_slug, c.name AS category_name, c.color AS category_color,
    (SELECT MIN(v.price) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS min_price,
    (SELECT COALESCE(SUM(CASE WHEN v.stock - v.reserved > 0 THEN v.stock - v.reserved ELSE 0 END), 0)
       FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS total_available,
    (SELECT AVG(r.rating) FROM reviews r WHERE r.product_id = p.id AND r.status = 'published') AS rating_avg,
    (SELECT COUNT(*) FROM reviews r WHERE r.product_id = p.id AND r.status = 'published') AS rating_count
  FROM products p
  JOIN categories c ON c.id = p.category_id
`;

export class ProductRepository {
  constructor(db) {
    this.db = db;
  }

  listCategories() {
    return this.db.prepare('SELECT * FROM categories ORDER BY sort_order, id').all();
  }

  listCategoriesWithCounts() {
    return this.db.prepare(`
      SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.is_active = 1) AS product_count
      FROM categories c ORDER BY c.sort_order, c.id
    `).all();
  }

  getCategoryBySlug(slug) {
    return this.db.prepare('SELECT * FROM categories WHERE slug = ?').get(slug) || null;
  }

  getCategoryById(id) {
    return this.db.prepare('SELECT * FROM categories WHERE id = ?').get(id) || null;
  }

  normalizeQuery(q) {
    return normalizeSearch(q);
  }

  buildWhere(filters = {}) {
    const where = ['p.is_active = 1'];
    const params = [];
    if (filters.category && filters.category !== 'all') {
      where.push('c.slug = ?');
      params.push(filters.category);
    }
    const q = normalizeSearch(filters.q || '');
    if (q) {
      where.push("p.search_text LIKE ? ESCAPE '\\'");
      params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`);
    }
    if (filters.minPrice !== null && filters.minPrice !== undefined) {
      where.push('EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1 AND v.price >= ?)');
      params.push(filters.minPrice);
    }
    if (filters.maxPrice !== null && filters.maxPrice !== undefined) {
      where.push('EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1 AND v.price <= ?)');
      params.push(filters.maxPrice);
    }
    if (filters.minPrice !== null && filters.minPrice !== undefined && filters.maxPrice !== null && filters.maxPrice !== undefined) {
      where.push('EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1 AND v.price >= ? AND v.price <= ?)');
      params.push(filters.minPrice, filters.maxPrice);
    }
    if (filters.inStock) {
      where.push('EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1 AND v.stock - v.reserved > 0)');
    }
    if (filters.discount) {
      where.push('EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1 AND v.old_price IS NOT NULL AND v.old_price > v.price)');
    }
    return { whereSql: where.join(' AND '), params };
  }

  orderBy(sort) {
    switch (sort) {
      case 'price_asc': return 'min_price ASC, p.name ASC';
      case 'price_desc': return 'min_price DESC, p.name ASC';
      case 'new': return 'p.is_new DESC, p.id DESC';
      case 'name': return 'p.name COLLATE NOCASE ASC';
      case 'popular':
      default: return 'p.is_hit DESC, p.sort_order ASC, p.id ASC';
    }
  }

  list(filters = {}, { page = 1, perPage = 12 } = {}) {
    const { whereSql, params } = this.buildWhere(filters);
    const total = this.db.prepare(`
      SELECT COUNT(*) AS count FROM products p JOIN categories c ON c.id = p.category_id WHERE ${whereSql}
    `).get(...params).count;
    const pages = Math.max(1, Math.ceil(total / perPage));
    const safePage = Math.min(Math.max(1, page), pages);
    const items = this.db.prepare(`
      ${PRODUCT_SELECT} WHERE ${whereSql} ORDER BY ${this.orderBy(filters.sort)} LIMIT ? OFFSET ?
    `).all(...params, perPage, (safePage - 1) * perPage);
    return { items, total, pages, page: safePage, perPage };
  }

  countActive() {
    return this.db.prepare('SELECT COUNT(*) AS count FROM products WHERE is_active = 1').get().count;
  }

  listAdmin(filters = {}) {
    const where = [];
    const params = [];
    if (filters.q) {
      where.push("(p.name LIKE ? OR p.slug LIKE ?)");
      const like = `%${filters.q}%`;
      params.push(like, like);
    }
    if (filters.categoryId) {
      where.push('p.category_id = ?');
      params.push(filters.categoryId);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return this.db.prepare(`
      ${PRODUCT_SELECT} ${whereSql} ORDER BY p.sort_order ASC, p.id ASC
    `).all(...params);
  }

  getBySlug(slug) {
    return this.db.prepare(`${PRODUCT_SELECT} WHERE p.slug = ?`).get(slug) || null;
  }

  getById(id) {
    return this.db.prepare(`${PRODUCT_SELECT} WHERE p.id = ?`).get(id) || null;
  }

  getRawById(id) {
    return this.db.prepare('SELECT * FROM products WHERE id = ?').get(id) || null;
  }

  getVariants(productId, { activeOnly = true } = {}) {
    const sql = activeOnly
      ? 'SELECT * FROM product_variants WHERE product_id = ? AND is_active = 1 ORDER BY sort_order, id'
      : 'SELECT * FROM product_variants WHERE product_id = ? ORDER BY sort_order, id';
    return this.db.prepare(sql).all(productId);
  }

  getAllVariantsForProducts(productIds) {
    if (!productIds.length) return new Map();
    const placeholders = productIds.map(() => '?').join(',');
    const rows = this.db.prepare(`
      SELECT * FROM product_variants WHERE product_id IN (${placeholders}) AND is_active = 1 ORDER BY sort_order, id
    `).all(...productIds);
    const map = new Map();
    for (const row of rows) {
      if (!map.has(row.product_id)) map.set(row.product_id, []);
      map.get(row.product_id).push(row);
    }
    return map;
  }

  getVariantById(id) {
    return this.db.prepare(`
      SELECT v.*, p.name AS product_name, p.slug AS product_slug, p.is_active AS product_active,
        p.category_id, p.activation_instructions, p.short_description AS product_short_description,
        c.name AS category_name, c.slug AS category_slug
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      JOIN categories c ON c.id = p.category_id
      WHERE v.id = ?
    `).get(id) || null;
  }

  listHits(limit = 8) {
    return this.db.prepare(`
      ${PRODUCT_SELECT} WHERE p.is_active = 1 AND p.is_hit = 1 ORDER BY p.sort_order, p.id LIMIT ?
    `).all(limit);
  }

  listNew(limit = 4) {
    return this.db.prepare(`
      ${PRODUCT_SELECT} WHERE p.is_active = 1 AND p.is_new = 1 ORDER BY p.sort_order, p.id LIMIT ?
    `).all(limit);
  }

  listSimilar(product, limit = 4) {
    return this.db.prepare(`
      ${PRODUCT_SELECT} WHERE p.is_active = 1 AND p.category_id = ? AND p.id != ?
      ORDER BY p.is_hit DESC, p.sort_order, p.id LIMIT ?
    `).all(product.category_id, product.id, limit);
  }

  searchSuggestions(q, limit = 6) {
    const normalized = normalizeSearch(q);
    if (!normalized) return [];
    const like = `%${normalized.replace(/[%_\\]/g, '\\$&')}%`;
    return this.db.prepare(`
      SELECT p.id, p.name, p.slug, c.name AS category_name,
        (SELECT MIN(v.price) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS min_price
      FROM products p JOIN categories c ON c.id = p.category_id
      WHERE p.is_active = 1 AND p.search_text LIKE ? ESCAPE '\\'
      ORDER BY p.is_hit DESC, p.sort_order ASC, p.id ASC LIMIT ?
    `).all(like, limit);
  }

  buildSearchText(data, categoryName) {
    return normalizeSearch([
      data.name, data.slug, categoryName || '', data.shortDescription, data.description,
      data.keywords || '', data.brandMark
    ].join(' '));
  }

  createProduct(data, categoryName) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO products (slug, category_id, name, short_description, description, activation_instructions, included,
        brand_key, brand_mark, color1, color2, watermark, is_hit, is_new, is_active, sort_order, search_text, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.slug, data.categoryId, data.name, data.shortDescription, data.description,
      data.activationInstructions, data.included, data.brandKey, data.brandMark, data.color1, data.color2,
      data.watermark || data.name.split(' ')[0], data.isHit ? 1 : 0, data.isNew ? 1 : 0,
      data.isActive ? 1 : 0, data.sortOrder ?? 0, this.buildSearchText(data, categoryName), now, now
    );
    return Number(info.lastInsertRowid);
  }

  updateProduct(id, data, categoryName) {
    const now = nowIso();
    this.db.prepare(`
      UPDATE products SET slug = ?, category_id = ?, name = ?, short_description = ?, description = ?,
        activation_instructions = ?, included = ?, brand_key = ?, brand_mark = ?, color1 = ?, color2 = ?,
        watermark = ?, is_hit = ?, is_new = ?, is_active = ?, sort_order = ?, search_text = ?, updated_at = ?
      WHERE id = ?
    `).run(
      data.slug, data.categoryId, data.name, data.shortDescription, data.description,
      data.activationInstructions, data.included, data.brandKey, data.brandMark, data.color1, data.color2,
      data.watermark || data.name.split(' ')[0], data.isHit ? 1 : 0, data.isNew ? 1 : 0,
      data.isActive ? 1 : 0, data.sortOrder ?? 0, this.buildSearchText(data, categoryName), now, id
    );
  }

  rebuildSearchText(productId) {
    const product = this.getRawById(productId);
    if (!product) return;
    const category = this.getCategoryById(product.category_id);
    const text = normalizeSearch([
      product.name, product.slug, category?.name || '', product.short_description,
      product.description, product.brand_mark
    ].join(' '));
    this.db.prepare('UPDATE products SET search_text = ? WHERE id = ?').run(text, productId);
  }

  setActive(id, active) {
    this.db.prepare('UPDATE products SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, nowIso(), id);
  }

  createVariant(data) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO product_variants (product_id, title, variant_type, duration_months, nominal, price, old_price,
        stock, reserved, is_active, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `).run(
      data.productId, data.title, data.variantType, data.durationMonths ?? null, data.nominal ?? null,
      data.price, data.oldPrice ?? null, data.stock ?? 0, data.isActive ? 1 : 0, data.sortOrder ?? 0, now, now
    );
    return Number(info.lastInsertRowid);
  }

  updateVariant(id, data) {
    this.db.prepare(`
      UPDATE product_variants SET title = ?, variant_type = ?, duration_months = ?, nominal = ?, price = ?,
        old_price = ?, stock = ?, is_active = ?, sort_order = ?, updated_at = ? WHERE id = ?
    `).run(
      data.title, data.variantType, data.durationMonths ?? null, data.nominal ?? null,
      data.price, data.oldPrice ?? null, data.stock, data.isActive ? 1 : 0, data.sortOrder ?? 0, nowIso(), id
    );
  }

  getVariantRaw(id) {
    return this.db.prepare('SELECT * FROM product_variants WHERE id = ?').get(id) || null;
  }

  listAllVariantsForAdmin() {
    return this.db.prepare(`
      SELECT v.*, p.name AS product_name, p.slug AS product_slug,
        (SELECT COUNT(*) FROM inventory_keys k WHERE k.variant_id = v.id AND k.status = 'available') AS available_keys
      FROM product_variants v JOIN products p ON p.id = v.product_id
      ORDER BY p.sort_order, p.id, v.sort_order, v.id
    `).all();
  }

  listActiveVariantsWithProducts() {
    return this.db.prepare(`
      SELECT v.id, v.title, v.price, v.stock, v.reserved, p.name AS product_name, p.slug AS product_slug
      FROM product_variants v JOIN products p ON p.id = v.product_id
      WHERE v.is_active = 1 AND p.is_active = 1
      ORDER BY p.sort_order, p.id, v.sort_order, v.id
    `).all();
  }

  // Categories CRUD
  createCategory(data) {
    const now = nowIso();
    const info = this.db.prepare(`
      INSERT INTO categories (slug, name, icon, color, description, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(data.slug, data.name, data.icon, data.color, data.description, data.sortOrder ?? 0, now, now);
    return Number(info.lastInsertRowid);
  }

  updateCategory(id, data) {
    this.db.prepare(`
      UPDATE categories SET slug = ?, name = ?, icon = ?, color = ?, description = ?, sort_order = ?, updated_at = ? WHERE id = ?
    `).run(data.slug, data.name, data.icon, data.color, data.description, data.sortOrder ?? 0, nowIso(), id);
  }
}
