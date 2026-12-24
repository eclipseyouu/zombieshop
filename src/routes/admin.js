import express from 'express';
import { AppError, errorPayload } from '../utils/errors.js';
import { setFlash } from '../middleware/flash.js';
import { createAuthMiddleware } from '../middleware/session.js';
import { withTransaction } from '../database/connection.js';
import { REFUND_REASONS } from '../services/RefundService.js';
import { QUICK_ANSWERS } from '../services/SupportService.js';
import { ORDER_STATUS_HINTS, STATUS_LABELS } from '../utils/money.js';

function flashError(res, message, fallback = '/admin') {
  setFlash(res, 'error', message);
  return res.redirect(fallback);
}

function productValuesFromRow(row) {
  if (!row) {
    return {
      name: '', slug: '', categoryId: '', shortDescription: '', description: '', activationInstructions: '',
      included: '', brandKey: '', brandMark: '', color1: '#1b2a16', color2: '#3c6b24', watermark: '',
      isHit: false, isNew: false, isActive: true, sortOrder: 0
    };
  }
  return {
    ...row,
    categoryId: row.category_id,
    shortDescription: row.short_description,
    activationInstructions: row.activation_instructions,
    brandKey: row.brand_key,
    brandMark: row.brand_mark,
    isHit: Boolean(row.is_hit),
    isNew: Boolean(row.is_new),
    isActive: Boolean(row.is_active),
    sortOrder: row.sort_order
  };
}

function variantValuesFromRow(row) {
  if (!row) return { title: '', sku: '', durationDays: '', price: '', oldPrice: '', stock: 0, isActive: true, sortOrder: 0 };
  return {
    ...row,
    durationDays: row.duration_days ?? '',
    oldPrice: row.old_price ? Number(row.old_price) / 100 : '',
    price: Number(row.price) / 100,
    isActive: Boolean(row.is_active),
    sortOrder: row.sort_order
  };
}

function promoValuesFromRow(row) {
  if (!row) {
    return { code: '', discountType: 'percent', value: '', minOrderAmount: '', startsAt: '', endsAt: '', maxUses: '', maxUsesPerUser: '', isActive: true };
  }
  return {
    ...row,
    discountType: row.discount_type,
    value: row.discount_type === 'fixed' ? Number(row.value) / 100 : row.value,
    minOrderAmount: Number(row.min_order_amount || 0) / 100,
    startsAt: row.starts_at ? String(row.starts_at).slice(0, 10) : '',
    endsAt: row.ends_at ? String(row.ends_at).slice(0, 10) : '',
    maxUses: row.max_uses ?? '',
    maxUsesPerUser: row.max_uses_per_user ?? '',
    isActive: Boolean(row.is_active)
  };
}

export function createAdminRouter({ services }) {
  const router = express.Router();
  const {
    adminService, orderService, ordersRepo, paymentService, refundService, refundRepo,
    productService, productRepo, promoService, inventoryService, supportService,
    supportRepo, reviewRepo, db, logger
  } = services;
  const { requireAdmin } = createAuthMiddleware();

  router.use('/admin', requireAdmin);
  router.use('/admin', (req, res, next) => {
    res.locals.adminNav = true;
    next();
  });

  router.get('/admin', (req, res) => {
    const dashboard = adminService.dashboard();
    const promos = promoService.repo.listWithStats();
    res.render('admin/dashboard', {
      title: 'Админ-панель — ZombieShop',
      metaDescription: 'Панель администратора ZombieShop.',
      dashboard,
      promos,
      pageClass: 'page-admin'
    });
  });

  // ---------- Orders ----------

  router.get('/admin/orders', (req, res) => {
    const status = String(req.query.status || '');
    const q = String(req.query.q || '').trim();
    const orders = ordersRepo.listAll({ status, q, limit: 200 });
    res.render('admin/orders', {
      title: 'Заказы — админ-панель',
      metaDescription: 'Управление заказами ZombieShop.',
      orders,
      filters: { status, q },
      pageClass: 'page-admin'
    });
  });

  router.get('/admin/orders/:id', (req, res, next) => {
    try {
      const order = orderService.getByIdForAdmin(req.params.id);
      const view = orderService.getView(order);
      const refundRequests = refundRepo.listRequests({}).filter((r) => r.order_id === order.id);
      res.render('admin/order', {
        title: `Заказ ${order.order_number} — админ-панель`,
        metaDescription: 'Детали заказа.',
        view,
        refundRequests,
        refundReasons: REFUND_REASONS,
        pageClass: 'page-admin'
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/admin/orders/:id/cancel', async (req, res) => {
    try {
      const order = orderService.getByIdForAdmin(req.params.id);
      if (!['created', 'pending', 'processing'].includes(order.status)) {
        return flashError(res, 'Отменить можно только неоплаченный заказ', `/admin/orders/${order.id}`);
      }
      await paymentService.cancelPendingOrder(order, { comment: 'Заказ отменён администратором' });
      adminService.log(req.user.id, 'order.cancel', 'order', order.id);
      setFlash(res, 'success', `Заказ ${order.order_number} отменён.`);
      return res.redirect(`/admin/orders/${order.id}`);
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, `/admin/orders/${req.params.id}`);
      throw error;
    }
  });

  router.post('/admin/orders/:id/fulfill', (req, res) => {
    try {
      const order = orderService.getByIdForAdmin(req.params.id);
      if (!['paid', 'fulfilled'].includes(order.status)) {
        return flashError(res, 'Выдать товар можно только для оплаченного заказа', `/admin/orders/${order.id}`);
      }
      const result = withTransaction(db, () => orderService.fulfillPaidOrder(order.id));
      adminService.log(req.user.id, 'order.fulfill', 'order', order.id, result);
      if (result.shortage) {
        setFlash(res, 'error', `Выдано ${result.delivered} из ${result.total}. Пополните склад ключей и повторите.`);
      } else {
        setFlash(res, 'success', 'Все коды выданы, заказ выполнен.');
      }
      return res.redirect(`/admin/orders/${order.id}`);
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, `/admin/orders/${req.params.id}`);
      throw error;
    }
  });

  // ---------- Refunds ----------

  router.get('/admin/refunds', (req, res) => {
    const status = String(req.query.status || '');
    const requests = refundService.listRequests(status);
    const refunds = refundService.listRefunds('');
    res.render('admin/refunds', {
      title: 'Возвраты — админ-панель',
      metaDescription: 'Управление возвратами ZombieShop.',
      requests,
      refunds,
      status,
      refundReasons: REFUND_REASONS,
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/refunds/:id/approve', async (req, res) => {
    const id = Number(req.params.id);
    const simulateFailure = ['1', 'on', 'true'].includes(String(req.body?.simulateFailure || ''));
    try {
      await refundService.approveRequest(id, req.user.id, {
        adminComment: req.body?.adminComment || '',
        simulateFailure
      });
      adminService.log(req.user.id, 'refund.approve', 'refund_request', id, { simulateFailure });
      setFlash(res, 'success', 'Возврат одобрен, платёж возвращён провайдером.');
      res.redirect('/admin/refunds');
    } catch (error) {
      if (error instanceof AppError) {
        logger?.warn('admin.refund_approve_failed', { id, error: error.message });
        return flashError(res, error.message, '/admin/refunds');
      }
      throw error;
    }
  });

  router.post('/admin/refunds/:id/reject', (req, res) => {
    const id = Number(req.params.id);
    try {
      refundService.rejectRequest(id, req.user.id, { adminComment: req.body?.adminComment || '' });
      adminService.log(req.user.id, 'refund.reject', 'refund_request', id);
      setFlash(res, 'success', 'Заявка на возврат отклонена.');
      res.redirect('/admin/refunds');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/refunds');
      throw error;
    }
  });

  // ---------- Products ----------

  router.get('/admin/products', (req, res) => {
    const q = String(req.query.q || '').trim();
    const categoryId = Number(req.query.category) || null;
    const active = String(req.query.active || '');
    let items = productService.listAdminProducts({ q, categoryId });
    if (active === '1') items = items.filter((p) => p.isActive);
    if (active === '0') items = items.filter((p) => !p.isActive);
    res.render('admin/products', {
      title: 'Товары — админ-панель',
      metaDescription: 'Управление каталогом ZombieShop.',
      items,
      categories: productService.listCategories(),
      filters: { q, categoryId, active },
      pageClass: 'page-admin'
    });
  });

  router.get('/admin/products/new', (req, res) => {
    res.render('admin/product-form', {
      title: 'Новый товар — админ-панель',
      metaDescription: 'Создание товара.',
      productId: null,
      values: productValuesFromRow(null),
      valuesRaw: null,
      categories: productService.listCategories(),
      error: null,
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/products', (req, res) => {
    try {
      const product = productService.createProduct(req.body);
      adminService.log(req.user.id, 'product.create', 'product', product.id, { name: product.name });
      setFlash(res, 'success', `Товар «${product.name}» создан. Добавьте тарифы.`);
      res.redirect(`/admin/products/${product.id}/edit`);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).render('admin/product-form', {
          title: 'Новый товар — админ-панель',
          metaDescription: 'Создание товара.',
          productId: null,
          values: { ...productValuesFromRow(null), ...req.body },
          valuesRaw: null,
          categories: productService.listCategories(),
          error: error.message,
          pageClass: 'page-admin'
        });
        return;
      }
      throw error;
    }
  });

  router.get('/admin/products/:id/edit', (req, res, next) => {
    try {
      const raw = productRepo.getRawById(Number(req.params.id));
      if (!raw) return next(new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404));
      const variants = productRepo.getVariants(raw.id, { activeOnly: false });
      return res.render('admin/product-form', {
        title: `Товар «${raw.name}» — админ-панель`,
        metaDescription: 'Редактирование товара.',
        productId: raw.id,
        values: productValuesFromRow(raw),
        valuesRaw: raw,
        variants,
        categories: productService.listCategories(),
        error: null,
        pageClass: 'page-admin'
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/admin/products/:id', (req, res, next) => {
    const id = Number(req.params.id);
    try {
      const product = productService.updateProduct(id, req.body);
      adminService.log(req.user.id, 'product.update', 'product', id, { name: product.name });
      setFlash(res, 'success', 'Товар сохранён.');
      res.redirect(`/admin/products/${id}/edit`);
    } catch (error) {
      if (error instanceof AppError) {
        const raw = productRepo.getRawById(id);
        if (!raw) return next(error);
        return res.status(error.status).render('admin/product-form', {
          title: `Товар «${raw.name}» — админ-панель`,
          metaDescription: 'Редактирование товара.',
          productId: raw.id,
          values: { ...productValuesFromRow(raw), ...req.body },
          valuesRaw: raw,
          variants: productRepo.getVariants(raw.id, { activeOnly: false }),
          categories: productService.listCategories(),
          error: error.message,
          pageClass: 'page-admin'
        });
      }
      return next(error);
    }
  });

  router.post('/admin/products/:id/toggle', (req, res) => {
    try {
      const raw = productRepo.getRawById(Number(req.params.id));
      if (!raw) throw new AppError('PRODUCT_NOT_FOUND', 'Товар не найден', 404);
      const active = !raw.is_active;
      productService.setProductActive(raw.id, active);
      adminService.log(req.user.id, 'product.toggle', 'product', raw.id, { active });
      setFlash(res, 'success', active ? 'Товар включён в каталог.' : 'Товар скрыт из каталога.');
      res.redirect('/admin/products');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/products');
      throw error;
    }
  });

  // ---------- Variants ----------

  router.post('/admin/products/:id/variants', (req, res) => {
    const productId = Number(req.params.id);
    try {
      const variant = productService.createVariant(productId, req.body);
      adminService.log(req.user.id, 'variant.create', 'variant', variant.id, { productId });
      setFlash(res, 'success', `Тариф «${variant.title}» добавлен.`);
      res.redirect(`/admin/products/${productId}/edit#variants`);
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, error.message, 'error');
        return res.redirect(`/admin/products/${productId}/edit#variants`);
      }
      throw error;
    }
  });

  router.get('/admin/variants/:id/edit', (req, res, next) => {
    try {
      const variant = productService.repo.getVariantRaw(Number(req.params.id));
      if (!variant) return next(new AppError('VARIANT_NOT_FOUND', 'Тариф не найден', 404));
      const raw = productRepo.getRawById(variant.product_id);
      return res.render('admin/variant-form', {
        title: `Тариф «${variant.title}» — админ-панель`,
        metaDescription: 'Редактирование тарифа.',
        product: raw,
        variantId: variant.id,
        values: variantValuesFromRow(variant),
        error: null,
        pageClass: 'page-admin'
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/admin/variants/:id', (req, res, next) => {
    const id = Number(req.params.id);
    try {
      const existing = productService.getVariant(id);
      productService.updateVariant(id, req.body);
      adminService.log(req.user.id, 'variant.update', 'variant', id);
      setFlash(res, 'success', 'Тариф сохранён.');
      res.redirect(`/admin/products/${existing.product_id}/edit#variants`);
    } catch (error) {
      if (error instanceof AppError) {
        const variant = productService.repo.getVariantRaw(id);
        if (!variant) return next(error);
        return res.status(error.status).render('admin/variant-form', {
          title: `Тариф «${variant.title}» — админ-панель`,
          metaDescription: 'Редактирование тарифа.',
          product: productRepo.getRawById(variant.product_id),
          variantId: variant.id,
          values: variantValuesFromRow(variant),
          error: error.message,
          pageClass: 'page-admin'
        });
      }
      return next(error);
    }
  });

  router.post('/admin/variants/:id/delete', (req, res) => {
    const id = Number(req.params.id);
    try {
      const existing = productService.getVariant(id);
      productService.deleteVariant(id);
      adminService.log(req.user.id, 'variant.delete', 'variant', id);
      setFlash(res, 'success', 'Тариф удалён.');
      res.redirect(`/admin/products/${existing.product_id}/edit#variants`);
    } catch (error) {
      if (error instanceof AppError) {
        const variant = productService.repo.getVariantRaw(id);
        const target = variant ? `/admin/products/${variant.product_id}/edit#variants` : '/admin/products';
        return flashError(res, error.message, target);
      }
      throw error;
    }
  });

  // ---------- Categories ----------

  router.get('/admin/categories', (req, res) => {
    const categories = productService.listCategories();
    const editId = Number(req.query.edit);
    const editing = Number.isInteger(editId) && editId > 0 ? productService.repo.getCategoryById(editId) : null;
    res.render('admin/categories', {
      title: 'Категории — админ-панель',
      metaDescription: 'Управление категориями ZombieShop.',
      categories,
      editing,
      values: editing || { name: '', slug: '', icon: 'gift', color: '#b5f643', description: '', sort_order: 0 },
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/categories', (req, res) => {
    try {
      const category = productService.createCategory(req.body);
      adminService.log(req.user.id, 'category.create', 'category', category.id);
      setFlash(res, 'success', 'Категория создана.');
      res.redirect('/admin/categories');
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, error.message, 'error');
        return res.redirect('/admin/categories');
      }
      throw error;
    }
  });

  router.post('/admin/categories/:id', (req, res) => {
    try {
      productService.updateCategory(Number(req.params.id), req.body);
      adminService.log(req.user.id, 'category.update', 'category', Number(req.params.id));
      setFlash(res, 'success', 'Категория сохранена.');
      res.redirect('/admin/categories');
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, error.message, 'error');
        return res.redirect(`/admin/categories?edit=${encodeURIComponent(req.params.id)}`);
      }
      throw error;
    }
  });

  router.post('/admin/categories/:id/delete', (req, res) => {
    try {
      productService.deleteCategory(Number(req.params.id));
      adminService.log(req.user.id, 'category.delete', 'category', Number(req.params.id));
      setFlash(res, 'success', 'Категория удалена.');
      res.redirect('/admin/categories');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/categories');
      throw error;
    }
  });

  // ---------- Promos ----------

  router.get('/admin/promos', (req, res) => {
    const promos = promoService.repo.listWithStats();
    res.render('admin/promos', {
      title: 'Промокоды — админ-панель',
      metaDescription: 'Управление промокодами ZombieShop.',
      promos,
      pageClass: 'page-admin'
    });
  });

  router.get('/admin/promos/new', (req, res) => {
    res.render('admin/promo-form', {
      title: 'Новый промокод — админ-панель',
      metaDescription: 'Создание промокода.',
      promoId: null,
      values: promoValuesFromRow(null),
      error: null,
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/promos', (req, res) => {
    try {
      const promo = adminService.createPromo(req.body);
      adminService.log(req.user.id, 'promo.create', 'promo', promo.id, { code: promo.code });
      setFlash(res, 'success', `Промокод ${promo.code} создан.`);
      res.redirect('/admin/promos');
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).render('admin/promo-form', {
          title: 'Новый промокод — админ-панель',
          metaDescription: 'Создание промокода.',
          promoId: null,
          values: { ...promoValuesFromRow(null), ...req.body, isActive: req.body?.isActive !== undefined ? ['1', 'on', 'true'].includes(String(req.body.isActive)) : true },
          error: error.message,
          pageClass: 'page-admin'
        });
        return;
      }
      throw error;
    }
  });

  router.get('/admin/promos/:id/edit', (req, res, next) => {
    const promo = promoService.repo.getById(Number(req.params.id));
    if (!promo) return next(new AppError('PROMO_NOT_FOUND', 'Промокод не найден', 404));
    const usages = promoService.repo.listUsages(promo.id);
    return res.render('admin/promo-form', {
      title: `Промокод ${promo.code} — админ-панель`,
      metaDescription: 'Редактирование промокода.',
      promoId: promo.id,
      values: promoValuesFromRow(promo),
      usages,
      error: null,
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/promos/:id', (req, res, next) => {
    const id = Number(req.params.id);
    try {
      const promo = adminService.updatePromo(id, req.body);
      adminService.log(req.user.id, 'promo.update', 'promo', id, { code: promo.code });
      setFlash(res, 'success', 'Промокод сохранён.');
      res.redirect('/admin/promos');
    } catch (error) {
      if (error instanceof AppError) {
        const promo = promoService.repo.getById(id);
        if (!promo) return next(error);
        return res.status(error.status).render('admin/promo-form', {
          title: `Промокод ${promo.code} — админ-панель`,
          metaDescription: 'Редактирование промокода.',
          promoId: promo.id,
          values: { ...promoValuesFromRow(promo), ...req.body, isActive: req.body?.isActive !== undefined ? ['1', 'on', 'true'].includes(String(req.body.isActive)) : true },
          usages: promoService.repo.listUsages(promo.id),
          error: error.message,
          pageClass: 'page-admin'
        });
      }
      return next(error);
    }
  });

  router.post('/admin/promos/:id/toggle', (req, res) => {
    try {
      const promo = promoService.repo.getById(Number(req.params.id));
      if (!promo) throw new AppError('PROMO_NOT_FOUND', 'Промокод не найден', 404);
      const active = !promo.is_active;
      adminService.togglePromo(promo.id, active);
      adminService.log(req.user.id, 'promo.toggle', 'promo', promo.id, { active });
      setFlash(res, 'success', active ? 'Промокод включён.' : 'Промокод отключён.');
      res.redirect('/admin/promos');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/promos');
      throw error;
    }
  });

  // ---------- Users ----------

  router.get('/admin/users', (req, res) => {
    const q = String(req.query.q || '').trim();
    res.render('admin/users', {
      title: 'Пользователи — админ-панель',
      metaDescription: 'Управление пользователями ZombieShop.',
      users: adminService.listUsers(q),
      q,
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/users/:id/block', (req, res) => {
    const id = Number(req.params.id);
    const blocked = ['1', 'on', 'true'].includes(String(req.body?.blocked || ''));
    try {
      adminService.toggleUserBlock(req.user.id, id, blocked);
      adminService.log(req.user.id, blocked ? 'user.block' : 'user.unblock', 'user', id);
      setFlash(res, 'success', blocked ? 'Пользователь заблокирован.' : 'Пользователь разблокирован.');
      res.redirect('/admin/users');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/users');
      throw error;
    }
  });

  // ---------- Inventory ----------

  router.get('/admin/inventory', (req, res) => {
    const filters = {
      variantId: req.query.variantId || '',
      status: String(req.query.status || '')
    };
    const data = adminService.listInventoryKeys(filters);
    res.render('admin/inventory', {
      title: 'Склад ключей — админ-панель',
      metaDescription: 'Управление ключами цифровых товаров.',
      ...data,
      filters,
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/inventory', (req, res) => {
    try {
      const added = adminService.addInventoryKeys(req.body?.variantId, req.body?.keys);
      adminService.log(req.user.id, 'inventory.add', 'variant', req.body?.variantId, { added });
      setFlash(res, 'success', `Добавлено ключей: ${added}.`);
      res.redirect('/admin/inventory');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/inventory');
      throw error;
    }
  });

  // ---------- Reviews ----------

  router.get('/admin/reviews', (req, res) => {
    const status = String(req.query.status || '');
    res.render('admin/reviews', {
      title: 'Отзывы — админ-панель',
      metaDescription: 'Модерация отзывов ZombieShop.',
      reviews: adminService.listReviews(status),
      status,
      pageClass: 'page-admin'
    });
  });

  router.post('/admin/reviews/:id/status', (req, res) => {
    try {
      const status = req.body?.status === 'published' ? 'published' : 'hidden';
      adminService.setReviewStatus(Number(req.params.id), status);
      adminService.log(req.user.id, 'review.status', 'review', Number(req.params.id), { status });
      setFlash(res, 'success', status === 'published' ? 'Отзыв опубликован.' : 'Отзыв скрыт.');
      res.redirect('/admin/reviews');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/reviews');
      throw error;
    }
  });

  router.post('/admin/reviews/:id/delete', (req, res) => {
    try {
      adminService.deleteReview(Number(req.params.id));
      adminService.log(req.user.id, 'review.delete', 'review', Number(req.params.id));
      setFlash(res, 'success', 'Отзыв удалён.');
      res.redirect('/admin/reviews');
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, '/admin/reviews');
      throw error;
    }
  });

  // ---------- Support ----------

  router.get('/admin/support', (req, res) => {
    const status = String(req.query.status || '');
    res.render('admin/support', {
      title: 'Поддержка — админ-панель',
      metaDescription: 'Обращения покупателей ZombieShop.',
      chats: adminService.listChats(status),
      status,
      pageClass: 'page-admin'
    });
  });

  router.get('/admin/support/:id', (req, res, next) => {
    try {
      const view = supportService.getChatView(Number(req.params.id), req);
      res.render('admin/support-chat', {
        title: `Диалог #${view.chat.id} — поддержка`,
        metaDescription: 'Диалог с покупателем.',
        view,
        chats: supportRepo.listForAdmin({}),
        quickAnswers: QUICK_ANSWERS,
        pageClass: 'page-admin'
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/admin/support/:id/reply', (req, res) => {
    const id = Number(req.params.id);
    try {
      supportService.adminReply(id, req.user.id, req.body?.body);
      supportService.clearTyping(id, 'operator');
      res.redirect(`/admin/support/${id}#messages`);
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, `/admin/support/${id}`);
      throw error;
    }
  });

  router.post('/admin/support/:id/close', (req, res) => {
    const id = Number(req.params.id);
    try {
      supportService.closeChat(id);
      supportService.clearTyping(id, 'operator');
      supportService.clearTyping(id, 'customer');
      adminService.log(req.user.id, 'support.close', 'support_chat', id);
      setFlash(res, 'success', 'Диалог закрыт.');
      res.redirect(`/admin/support/${id}`);
    } catch (error) {
      if (error instanceof AppError) return flashError(res, error.message, `/admin/support/${id}`);
      throw error;
    }
  });

  // ---------- Webhooks & logs ----------

  router.get('/admin/webhooks', (req, res) => {
    const filters = { result: String(req.query.result || ''), eventId: String(req.query.eventId || '').trim() };
    const events = adminService.listWebhooks(filters);
    res.render('admin/webhooks', {
      title: 'Webhook-журнал — админ-панель',
      metaDescription: 'Журнал входящих webhook ZombiePay.',
      events,
      filters,
      webhookUrl: services.config.zombiePay.webhookUrl,
      pageClass: 'page-admin'
    });
  });

  router.get('/admin/logs', (req, res) => {
    res.render('admin/logs', {
      title: 'Журнал действий — админ-панель',
      metaDescription: 'Журнал действий администраторов.',
      logs: adminService.listLogs(200),
      pageClass: 'page-admin'
    });
  });

  return router;
}

export { errorPayload, STATUS_LABELS, ORDER_STATUS_HINTS };
