import { nowIso } from '../database/connection.js';
import { AppError } from '../utils/errors.js';

export class AdminService {
  constructor({ db, ordersRepo, usersRepo, productsRepo, paymentsRepo, webhookRepo, refundRepo, supportRepo, reviewRepo, sessionsRepo, inventoryService, productService, promoService, logger }) {
    this.db = db;
    this.ordersRepo = ordersRepo;
    this.usersRepo = usersRepo;
    this.productsRepo = productsRepo;
    this.paymentsRepo = paymentsRepo;
    this.webhookRepo = webhookRepo;
    this.refundRepo = refundRepo;
    this.supportRepo = supportRepo;
    this.reviewRepo = reviewRepo;
    this.sessionsRepo = sessionsRepo;
    this.inventory = inventoryService;
    this.productService = productService;
    this.promoService = promoService;
    this.logger = logger;
  }

  log(adminId, action, entityType = null, entityId = null, details = null) {
    this.db.prepare(`
      INSERT INTO admin_logs (admin_id, action, entity_type, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)
    `).run(adminId ?? null, action, entityType, entityId !== null && entityId !== undefined ? String(entityId) : null,
      details ? (typeof details === 'string' ? details : JSON.stringify(details)) : null, nowIso());
  }

  listLogs(limit = 100) {
    return this.db.prepare(`
      SELECT l.*, u.name AS admin_name, u.email AS admin_email FROM admin_logs l
      LEFT JOIN users u ON u.id = l.admin_id ORDER BY l.id DESC LIMIT ?
    `).all(limit);
  }

  lowStock(threshold = 3) {
    return this.db.prepare(`
      SELECT v.id, v.title AS variant_title, v.stock, v.reserved, (v.stock - v.reserved) AS available, v.price,
        p.name AS product_name, p.slug AS product_slug, p.id AS product_id
      FROM product_variants v JOIN products p ON p.id = v.product_id
      WHERE p.is_active = 1 AND v.is_active = 1 AND (v.stock - v.reserved) <= ?
      ORDER BY available ASC, p.sort_order ASC LIMIT 20
    `).all(threshold);
  }

  activeReservations() {
    return this.db.prepare(`
      SELECT r.*, o.order_number, o.status AS order_status, p.name AS product_name, v.title AS variant_title
      FROM inventory_reservations r
      JOIN orders o ON o.id = r.order_id
      JOIN product_variants v ON v.id = r.variant_id
      JOIN products p ON p.id = v.product_id
      WHERE r.status = 'active' ORDER BY r.expires_at ASC LIMIT 50
    `).all();
  }

  pendingRefundsCount() {
    return this.db.prepare("SELECT COUNT(*) AS count FROM refund_requests WHERE status = 'pending'").get().count;
  }

  pendingReviewsCount() {
    return this.db.prepare("SELECT COUNT(*) AS count FROM reviews WHERE status = 'hidden'").get().count;
  }

  dashboard() {
    const ordersStats = this.ordersRepo.stats();
    const paymentsStats = this.paymentsRepo.stats();
    const recentOrders = this.ordersRepo.listAll({ limit: 8 });
    const revenueByDay = this.ordersRepo.revenueByDay(14);
    const lowStock = this.lowStock(3);
    return {
      orders: ordersStats,
      payments: paymentsStats,
      usersCount: this.usersRepo.count(),
      productsCount: this.productsRepo.countActive(),
      sessionsCount: this.sessionsRepo.count(),
      pendingRefunds: this.pendingRefundsCount(),
      openChats: this.supportRepo.countOpen(),
      pendingReviews: this.pendingReviewsCount(),
      recentOrders,
      revenueByDay,
      lowStock,
      activeReservations: this.activeReservations()
    };
  }

  // ---------- Promo admin ----------

  parsePromoInput(input = {}) {
    const code = this.promoService.normalizeCode(input.code);
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) {
      throw new AppError('INVALID_CODE', 'Промокод: 3–30 латинских букв, цифр, дефис или подчёркивание', 400, { field: 'code' });
    }
    const discountType = input.discountType === 'fixed' ? 'fixed' : 'percent';
    const rawValue = Number(String(input.value ?? '').replace(',', '.'));
    let value;
    if (discountType === 'percent') {
      if (!Number.isInteger(rawValue) || rawValue < 1 || rawValue > 90) {
        throw new AppError('INVALID_VALUE', 'Скидка в процентах должна быть целым числом от 1 до 90', 400, { field: 'value' });
      }
      value = rawValue;
    } else {
      if (!Number.isFinite(rawValue) || rawValue <= 0) {
        throw new AppError('INVALID_VALUE', 'Укажите размер фиксированной скидки в рублях', 400, { field: 'value' });
      }
      value = Math.round(rawValue * 100);
    }
    const minRaw = String(input.minOrderAmount ?? '').trim().replace(',', '.');
    const minRub = minRaw === '' ? 0 : Number(minRaw);
    if (!Number.isFinite(minRub) || minRub < 0) {
      throw new AppError('INVALID_MIN_AMOUNT', 'Минимальная сумма должна быть неотрицательным числом', 400, { field: 'minOrderAmount' });
    }
    const parseLimit = (raw, field) => {
      if (raw === undefined || raw === null || String(raw).trim() === '') return null;
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) throw new AppError('INVALID_LIMIT', 'Лимит должен быть положительным целым числом или пустым', 400, { field });
      return n;
    };
    const parseDate = (raw, field, endOfDay = false) => {
      if (!raw || String(raw).trim() === '') return null;
      const date = new Date(String(raw));
      if (Number.isNaN(date.getTime())) throw new AppError('INVALID_DATE', 'Некорректная дата', 400, { field });
      if (endOfDay) date.setUTCHours(23, 59, 59, 999);
      else date.setUTCHours(0, 0, 0, 0);
      return date.toISOString();
    };
    const startsAt = parseDate(input.startsAt, 'startsAt');
    const endsAt = parseDate(input.endsAt, 'endsAt', true);
    if (startsAt && endsAt && endsAt < startsAt) {
      throw new AppError('INVALID_DATES', 'Дата окончания должна быть позже даты начала', 400, { field: 'endsAt' });
    }
    const yes = (v) => ['1', 'true', 'on', 'yes'].includes(String(v).toLowerCase());
    return {
      code, discountType, value, minOrderAmount: Math.round(minRub * 100),
      startsAt, endsAt,
      maxUses: parseLimit(input.maxUses, 'maxUses'),
      maxUsesPerUser: parseLimit(input.maxUsesPerUser, 'maxUsesPerUser'),
      isActive: input.isActive === undefined ? true : yes(input.isActive)
    };
  }

  createPromo(input) {
    const data = this.parsePromoInput(input);
    const existing = this.promoService.repo.findByCode(data.code);
    if (existing) throw new AppError('PROMO_EXISTS', 'Промокод с таким кодом уже существует', 409, { field: 'code' });
    const id = this.promoService.repo.create(data);
    return this.promoService.repo.getById(id);
  }

  updatePromo(id, input) {
    const existing = this.promoService.repo.getById(Number(id));
    if (!existing) throw new AppError('PROMO_NOT_FOUND', 'Промокод не найден', 404);
    const data = this.parsePromoInput(input);
    const duplicate = this.promoService.repo.findByCode(data.code);
    if (duplicate && duplicate.id !== existing.id) throw new AppError('PROMO_EXISTS', 'Промокод с таким кодом уже существует', 409, { field: 'code' });
    this.promoService.repo.update(existing.id, data);
    return this.promoService.repo.getById(existing.id);
  }

  togglePromo(id, active) {
    const existing = this.promoService.repo.getById(Number(id));
    if (!existing) throw new AppError('PROMO_NOT_FOUND', 'Промокод не найден', 404);
    this.promoService.repo.setActive(existing.id, active);
  }

  // ---------- Users ----------

  listUsers(q = '') {
    return this.usersRepo.list({ q: String(q || '').trim() });
  }

  toggleUserBlock(adminId, userId, blocked) {
    const user = this.usersRepo.findById(Number(userId));
    if (!user) throw new AppError('USER_NOT_FOUND', 'Пользователь не найден', 404);
    if (user.id === adminId) throw new AppError('CANNOT_BLOCK_SELF', 'Нельзя заблокировать самого себя', 409);
    if (blocked && user.role === 'admin' && this.usersRepo.countAdmins() <= 1) {
      throw new AppError('LAST_ADMIN', 'Нельзя заблокировать единственного администратора', 409);
    }
    this.usersRepo.setBlocked(user.id, blocked);
    if (blocked) this.sessionsRepo.deleteByUser(user.id);
    return this.usersRepo.findById(user.id);
  }

  // ---------- Inventory ----------

  addInventoryKeys(variantId, keysText) {
    const lines = String(keysText || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) throw new AppError('EMPTY_KEYS', 'Вставьте хотя бы один ключ (по одному на строку)', 400);
    if (new Set(lines).size !== lines.length) throw new AppError('DUPLICATE_KEYS', 'В списке есть повторяющиеся ключи', 400);
    let added = 0;
    for (const key of lines) {
      this.inventory.addInventoryKey(Number(variantId), key);
      added += 1;
    }
    return added;
  }

  listInventoryKeys(filters = {}) {
    return {
      keys: this.inventory.listKeys({
        variantId: filters.variantId ? Number(filters.variantId) : null,
        status: filters.status || '',
        limit: 300
      }),
      counts: this.inventory.countsByStatus(),
      variants: this.productsRepo.listActiveVariantsWithProducts()
    };
  }

  // ---------- Reviews ----------

  listReviews(status = '') {
    return this.reviewRepo.listAll({ status });
  }

  setReviewStatus(id, status) {
    const review = this.reviewRepo.findById(Number(id));
    if (!review) throw new AppError('REVIEW_NOT_FOUND', 'Отзыв не найден', 404);
    this.reviewRepo.setStatus(review.id, status === 'published' ? 'published' : 'hidden');
    return this.reviewRepo.findById(review.id);
  }

  deleteReview(id) {
    const review = this.reviewRepo.findById(Number(id));
    if (!review) throw new AppError('REVIEW_NOT_FOUND', 'Отзыв не найден', 404);
    this.reviewRepo.delete(review.id);
  }

  // ---------- Support chats ----------

  listChats(status = '') {
    return this.supportRepo.listForAdmin({ status });
  }

  // ---------- Webhooks ----------

  listWebhooks(filters = {}) {
    return this.webhookRepo.listRecent({ limit: 150, result: filters.result || '', eventId: filters.eventId || '' });
  }
}
