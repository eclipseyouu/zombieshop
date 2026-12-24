import { AppError } from '../utils/errors.js';
import { parseRubToKopecks, slugifyRu, percentOf } from '../utils/money.js';
import { isValidHexColor, parseNonNegativeInt, parsePositiveInt, sanitizeText } from '../utils/validation.js';

export const SORT_OPTIONS = [
  { value: 'popular', label: 'Популярные' },
  { value: 'price_asc', label: 'Сначала дешевле' },
  { value: 'price_desc', label: 'Сначала дороже' },
  { value: 'new', label: 'Новинки' },
  { value: 'name', label: 'По названию' }
];

const LOGO_KEYS = new Set([
  'anthropic', 'canva', 'capcut', 'claude', 'cursor', 'discord', 'figma', 'githubcopilot', 'googlegemini', 'notion',
  'openai', 'perplexity', 'spotify', 'steam', 'telegram', 'vk', 'xbox', 'youtube'
]);

export class ProductService {
  constructor(db, productRepository) {
    this.db = db;
    this.repo = productRepository;
  }

  logoFor(product) {
    if (product.brand_key && LOGO_KEYS.has(product.brand_key)) return `/images/logos/${product.brand_key}.svg`;
    return null;
  }

  variantView(variant) {
    const available = Math.max(0, Number(variant.stock) - Number(variant.reserved));
    const price = Number(variant.price);
    const oldPrice = variant.old_price && Number(variant.old_price) > price ? Number(variant.old_price) : null;
    const discountPercent = oldPrice ? Math.max(1, Math.round((1 - price / oldPrice) * 100)) : 0;
    return {
      ...variant,
      available,
      old_price: oldPrice,
      discountPercent,
      inStock: Boolean(variant.is_active) && available > 0,
      lowStock: available > 0 && available <= 5,
      stockLabel: available <= 0 ? 'Нет в наличии' : available <= 5 ? `Осталось ${available} шт.` : 'В наличии'
    };
  }

  decorate(product, variants = []) {
    const activeVariants = variants.filter((v) => v.is_active);
    const availableOf = (v) => (v.available !== undefined ? Number(v.available) : Math.max(0, Number(v.stock) - Number(v.reserved)));
    const sorted = [...activeVariants].sort((a, b) => a.price - b.price || availableOf(b) - availableOf(a));
    const cheapest = sorted[0] || null;
    const firstAvailable = sorted.find((v) => availableOf(v) > 0) || cheapest;
    const totalAvailable = activeVariants.reduce((sum, v) => sum + availableOf(v), 0);
    const maxOld = Math.max(0, ...activeVariants.map((v) => Number(v.old_price || 0)));
    const withOld = activeVariants.find((v) => v.old_price && v.old_price > v.price);
    return {
      ...product,
      brandLogo: this.logoFor(product),
      watermark: product.watermark || String(product.name || '').split(' ')[0],
      variants: activeVariants.map((v) => this.variantView(v)),
      variantsCount: activeVariants.length,
      minPrice: cheapest ? Number(cheapest.price) : null,
      minOldPrice: withOld ? Number(withOld.old_price) : null,
      minDiscountPercent: withOld ? Math.round((1 - withOld.price / withOld.old_price) * 100) : 0,
      defaultVariantId: firstAvailable ? firstAvailable.id : null,
      defaultVariantTitle: firstAvailable ? firstAvailable.title : null,
      totalAvailable,
      inStock: totalAvailable > 0,
      rating: product.rating_avg ? Math.round(Number(product.rating_avg) * 10) / 10 : 0,
      reviewsCount: Number(product.rating_count || 0)
    };
  }

  buildCards(products) {
    const variantsMap = this.repo.getAllVariantsForProducts(products.map((p) => p.id));
    return products.map((product) => this.decorate(product, variantsMap.get(product.id) || []));
  }

  parseFilters(query = {}) {
    const category = String(query.category || 'all').trim() || 'all';
    const q = sanitizeText(query.q || '', 80);
    const minPrice = parseRubToKopecks(query.minPrice);
    const maxPrice = parseRubToKopecks(query.maxPrice);
    const sort = SORT_OPTIONS.some((s) => s.value === query.sort) ? query.sort : 'popular';
    const inStock = ['1', 'true', 'on'].includes(String(query.inStock || ''));
    const discount = ['1', 'true', 'on'].includes(String(query.discount || ''));
    const page = parsePositiveInt(query.page, 1) || 1;
    return { category, q, minPrice, maxPrice, sort, inStock, discount, page };
  }

  listCatalog(query = {}) {
    const filters = this.parseFilters(query);
    const perPage = 12;
    const result = this.repo.list(
      {
        category: filters.category, q: filters.q, minPrice: filters.minPrice, maxPrice: filters.maxPrice,
        sort: filters.sort, inStock: filters.inStock, discount: filters.discount
      },
      { page: filters.page, perPage }
    );
    const categories = this.repo.listCategoriesWithCounts();
    const selectedCategory = filters.category === 'all' ? null : categories.find((c) => c.slug === filters.category) || null;
    return {
      items: this.buildCards(result.items),
      total: result.total,
      pages: result.pages,
      page: result.page,
      perPage,
      filters,
      categories,
      selectedCategory,
      hasFilters: Boolean(filters.q || filters.category !== 'all' || filters.minPrice !== null || filters.maxPrice !== null || filters.inStock || filters.discount || filters.sort !== 'popular')
    };
  }

  listHits(limit = 8) {
    return this.buildCards(this.repo.listHits(limit));
  }

  listNew(limit = 4) {
    return this.buildCards(this.repo.listNew(limit));
  }

  searchSuggestions(q) {
    return this.repo.searchSuggestions(q, 6);
  }

  getProductDetail(slug) {
    const product = this.repo.getBySlug(String(slug || ''));
    if (!product || !product.is_active) throw new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);
    const variants = this.repo.getVariants(product.id, { activeOnly: true }).map((v) => this.variantView(v));
    const decorated = this.decorate(product, variants);
    const similar = this.buildCards(this.repo.listSimilar(product, 4));
    const category = this.repo.getCategoryBySlug(product.category_slug);
    return {
      product: decorated,
      variants,
      similar,
      category,
      defaultVariantId: decorated.defaultVariantId,
      minPrice: decorated.minPrice,
      totalAvailable: decorated.totalAvailable
    };
  }

  // ---------- Admin CRUD ----------

  parseProductInput(input = {}, existingId = null) {
    const name = sanitizeText(input.name, 120);
    if (name.length < 2) throw new AppError('INVALID_NAME', 'Название товара должно содержать минимум 2 символа', 400, { field: 'name' });
    let slug = sanitizeText(input.slug, 120).toLowerCase() || slugifyRu(name);
    slug = slug.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
    if (!slug) throw new AppError('INVALID_SLUG', 'Укажите slug латиницей (например, chatgpt-plus)', 400, { field: 'slug' });
    const categoryId = Number(input.categoryId);
    const category = this.repo.getCategoryById(categoryId);
    if (!category) throw new AppError('INVALID_CATEGORY', 'Выберите категорию', 400, { field: 'categoryId' });
    const duplicate = this.db.prepare('SELECT id FROM products WHERE slug = ?').get(slug);
    if (duplicate && duplicate.id !== existingId) throw new AppError('SLUG_TAKEN', 'Товар с таким slug уже существует', 409, { field: 'slug' });

    const shortDescription = sanitizeText(input.shortDescription, 300);
    if (shortDescription.length < 5) throw new AppError('INVALID_SHORT', 'Краткое описание должно быть не короче 5 символов', 400, { field: 'shortDescription' });
    const description = sanitizeText(input.description, 5000);
    const brandKey = sanitizeText(input.brandKey, 40).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const brandMark = sanitizeText(input.brandMark, 8);
    const color1 = isValidHexColor(input.color1) ? input.color1 : '#1b2a16';
    const color2 = isValidHexColor(input.color2) ? input.color2 : '#3c6b24';
    const watermark = sanitizeText(input.watermark, 30) || name.split(' ')[0];
    const yes = (v) => ['1', 'true', 'on', 'yes'].includes(String(v).toLowerCase());
    return {
      name, slug, categoryId: category.id, shortDescription, description,
      activationInstructions: sanitizeText(input.activationInstructions, 3000) || 'После оплаты код появится на странице заказа.',
      included: sanitizeText(input.included, 1500) || 'Один уникальный цифровой код на каждый экземпляр товара.',
      brandKey, brandMark, color1, color2, watermark,
      isHit: yes(input.isHit), isNew: yes(input.isNew), isActive: input.isActive === undefined ? true : yes(input.isActive),
      sortOrder: parseNonNegativeInt(input.sortOrder, 0) ?? 0
    };
  }

  createProduct(input) {
    const data = this.parseProductInput(input);
    const category = this.repo.getCategoryById(data.categoryId);
    const id = this.repo.createProduct(data, category?.name || '');
    return this.repo.getById(id);
  }

  updateProduct(id, input) {
    const existing = this.repo.getRawById(Number(id));
    if (!existing) throw new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);
    const data = this.parseProductInput(input, existing.id);
    const category = this.repo.getCategoryById(data.categoryId);
    this.repo.updateProduct(existing.id, data, category?.name || '');
    return this.repo.getById(existing.id);
  }

  setProductActive(id, active) {
    const existing = this.repo.getRawById(Number(id));
    if (!existing) throw new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);
    this.repo.setActive(existing.id, active);
  }

  parseVariantInput(input = {}) {
    const title = sanitizeText(input.title, 80);
    if (title.length < 1) throw new AppError('INVALID_TITLE', 'Укажите название тарифа', 400, { field: 'title' });
    const variantType = input.variantType === 'denomination' ? 'denomination' : 'subscription';
    let durationMonths = null;
    let nominal = null;
    if (variantType === 'subscription') {
      durationMonths = Number(input.durationMonths);
      if (!Number.isInteger(durationMonths) || durationMonths < 1 || durationMonths > 120) {
        throw new AppError('INVALID_DURATION', 'Срок должен быть целым числом месяцев (1–120)', 400, { field: 'durationMonths' });
      }
    } else {
      nominal = Number(input.nominal);
      if (!Number.isFinite(nominal) || nominal <= 0) {
        throw new AppError('INVALID_NOMINAL', 'Укажите номинал в рублях', 400, { field: 'nominal' });
      }
    }
    const price = parseRubToKopecks(input.price);
    if (price === null || price <= 0) throw new AppError('INVALID_PRICE', 'Укажите цену больше нуля (например, 590 или 590.50)', 400, { field: 'price' });
    const hasOld = input.oldPrice !== undefined && input.oldPrice !== null && String(input.oldPrice).trim() !== '';
    const oldPrice = hasOld ? parseRubToKopecks(input.oldPrice) : null;
    if (hasOld && (oldPrice === null || oldPrice <= price)) {
      throw new AppError('INVALID_OLD_PRICE', 'Старая цена должна быть больше текущей', 400, { field: 'oldPrice' });
    }
    const stock = parseNonNegativeInt(input.stock, 0);
    if (stock === null) throw new AppError('INVALID_STOCK', 'Остаток должен быть неотрицательным целым числом', 400, { field: 'stock' });
    const yes = (v) => ['1', 'true', 'on', 'yes'].includes(String(v).toLowerCase());
    return {
      title, variantType, durationMonths, nominal, price, oldPrice, stock,
      isActive: input.isActive === undefined ? true : yes(input.isActive),
      sortOrder: parseNonNegativeInt(input.sortOrder, 0) ?? 0
    };
  }

  createVariant(productId, input) {
    const product = this.repo.getRawById(Number(productId));
    if (!product) throw new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);
    const data = this.parseVariantInput(input);
    const duplicate = this.db.prepare('SELECT id FROM product_variants WHERE product_id = ? AND title = ?').get(product.id, data.title);
    if (duplicate) throw new AppError('VARIANT_TITLE_TAKEN', 'Тариф с таким названием уже есть у товара', 409, { field: 'title' });
    const id = this.repo.createVariant({ ...data, productId: product.id });
    return this.repo.getVariantRaw(id);
  }

  getVariant(id) {
    const variant = this.repo.getVariantRaw(Number(id));
    if (!variant) throw new AppError('VARIANT_NOT_FOUND', 'Тариф не найден', 404);
    return variant;
  }

  updateVariant(id, input) {
    const existing = this.getVariant(id);
    const data = this.parseVariantInput(input);
    const duplicate = this.db.prepare('SELECT id FROM product_variants WHERE product_id = ? AND title = ? AND id != ?').get(existing.product_id, data.title, existing.id);
    if (duplicate) throw new AppError('VARIANT_TITLE_TAKEN', 'Тариф с таким названием уже есть у товара', 409, { field: 'title' });
    if (data.stock < existing.reserved) {
      throw new AppError('STOCK_BELOW_RESERVED', `Нельзя установить остаток меньше зарезервированного (${existing.reserved} шт.)`, 409, { field: 'stock' });
    }
    this.repo.updateVariant(existing.id, data);
    return this.repo.getVariantRaw(existing.id);
  }

  deleteVariant(id) {
    const existing = this.getVariant(id);
    const used = this.db.prepare(`
      SELECT (SELECT COUNT(*) FROM order_items WHERE variant_id = ?) +
             (SELECT COUNT(*) FROM cart_items WHERE variant_id = ?) +
             (SELECT COUNT(*) FROM inventory_reservations WHERE variant_id = ? AND status = 'active') AS count
    `).get(existing.id, existing.id, existing.id).count;
    if (used > 0) {
      throw new AppError('VARIANT_IN_USE', 'Тариф используется в заказах или корзинах — отключите его вместо удаления', 409);
    }
    this.db.prepare('DELETE FROM product_variants WHERE id = ?').run(existing.id);
  }

  listAdminProducts(filters = {}) {
    const items = this.repo.listAdmin(filters);
    return this.buildCards(items);
  }

  listCategories() {
    return this.repo.listCategoriesWithCounts();
  }

  parseCategoryInput(input = {}, existingId = null) {
    const name = sanitizeText(input.name, 80);
    if (name.length < 2) throw new AppError('INVALID_NAME', 'Название категории слишком короткое', 400, { field: 'name' });
    let slug = sanitizeText(input.slug, 80).toLowerCase() || slugifyRu(name);
    slug = slug.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!slug) throw new AppError('INVALID_SLUG', 'Укажите slug категории латиницей', 400, { field: 'slug' });
    const duplicate = this.db.prepare('SELECT id FROM categories WHERE slug = ?').get(slug);
    if (duplicate && duplicate.id !== existingId) throw new AppError('CATEGORY_SLUG_TAKEN', 'Категория с таким slug уже есть', 409, { field: 'slug' });
    return {
      name, slug,
      icon: sanitizeText(input.icon, 40) || 'gift',
      color: isValidHexColor(input.color) ? input.color : '#b5f643',
      description: sanitizeText(input.description, 500),
      sortOrder: parseNonNegativeInt(input.sortOrder, 0) ?? 0
    };
  }

  createCategory(input) {
    const data = this.parseCategoryInput(input);
    const id = this.repo.createCategory(data);
    return this.repo.getCategoryById(id);
  }

  updateCategory(id, input) {
    const existing = this.repo.getCategoryById(Number(id));
    if (!existing) throw new AppError('CATEGORY_NOT_FOUND', 'Категория не найдена', 404);
    const data = this.parseCategoryInput(input, existing.id);
    this.repo.updateCategory(existing.id, data);
    return this.repo.getCategoryById(existing.id);
  }

  deleteCategory(id) {
    const existing = this.repo.getCategoryById(Number(id));
    if (!existing) throw new AppError('CATEGORY_NOT_FOUND', 'Категория не найдена', 404);
    const count = this.db.prepare('SELECT COUNT(*) AS count FROM products WHERE category_id = ?').get(existing.id).count;
    if (count > 0) throw new AppError('CATEGORY_IN_USE', 'В категории есть товары — сначала перенесите или удалите их', 409);
    this.db.prepare('DELETE FROM categories WHERE id = ?').run(existing.id);
  }
}
