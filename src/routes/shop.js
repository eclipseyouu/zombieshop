import express from 'express';
import { buildCart, addToCart, setCartQty, removeFromCart } from '../store/cart.js';
import { evaluatePromo } from '../store/promo.js';
import { SORT_OPTIONS } from '../store/products.js';
import { addReview } from '../store/reviews.js';
import { setFlash } from '../lib/flash.js';
import { safeBack, wantsJson, requireUser, isUserFacingError } from '../lib/http.js';
import { AppError, NotFoundError } from '../lib/errors.js';

export function buildShopRouter(rt) {
  const router = express.Router();

  const favIdsFor = (req) => (req.user ? rt.favorites.ids(req.user.id) : new Set());

  router.get('/', (req, res) => {
    const categories = rt.products.getCategories();
    const all = rt.products.list({ sort: 'popular', perPage: 48 });
    const top = all.items.slice(0, 8);
    const fresh = rt.products.list({ sort: 'new', perPage: 4 }).items;
    res.render('index', {
      title: 'ZombieShop — цифровые подписки, которые оживляют',
      description: 'ZombieShop — авторский магазин цифровых подписок: ИИ-сервисы, музыка, игры и творческие инструменты. Мгновенная выдача кодов, оплата через защищённый шлюз, возврат по заявке.',
      categories, top, fresh, totalProducts: all.total, favIds: favIdsFor(req), faq: rt.chat.faq,
    });
  });

  router.get('/catalog', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
    const requestedCategory = typeof req.query.category === 'string' ? req.query.category : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'popular';
    const categories = rt.products.getCategories();
    const activeCategory = requestedCategory ? rt.products.getCategoryBySlug(requestedCategory) : null;
    const result = rt.products.list({
      q,
      category: activeCategory ? activeCategory.slug : '',
      sort,
      page: Number(req.query.page) || 1,
      perPage: 12,
    });
    res.render('catalog', {
      title: activeCategory ? `${activeCategory.name} — каталог ZombieShop` : 'Каталог',
      description: 'Каталог цифровых подписок ZombieShop: фильтры по категориям, поиск, сортировка по цене, рейтингу и популярности.',
      ...result,
      categories,
      activeCategory,
      sortOptions: SORT_OPTIONS,
      favIds: favIdsFor(req),
    });
  });

  router.get('/product/:slug', (req, res, next) => {
    const product = rt.products.getBySlug(req.params.slug);
    if (!product) return next(new NotFoundError('Такого товара нет — возможно, его уже разобрали зомби'));
    const reviews = rt.products.getReviews(product.id);
    const rating = rt.products.getRatingSummary(product.id);
    const related = rt.products.getRelated(product, 4);
    let canReview = false;
    let reviewableOrder = null;
    if (req.user) {
      reviewableOrder = rt.orders.findReviewableOrder(req.user.id, product.id);
      canReview = Boolean(reviewableOrder);
    }
    res.render('product', {
      title: `${product.title} — купить подписку ${product.min_label} за ${Math.round(product.min_price / 100)} ₽`,
      description: `${product.tagline}. ${product.title}: выдача кода сразу после оплаты, оплата картой через защищённый шлюз, возврат по заявке.`,
      product, reviews, rating, related, favIds: favIdsFor(req), canReview, reviewableOrder,
    });
  });

  router.post('/product/:slug/review', requireUser, (req, res, next) => {
    const product = rt.products.getBySlug(req.params.slug);
    if (!product) return next(new NotFoundError('Товар не найден'));
    try {
      addReview(rt.db, { productId: product.id, userId: req.user.id, rating: req.body.rating, text: req.body.text });
      setFlash(req, 'ok', 'Спасибо! Отзыв опубликован и поможет другим покупателям.');
    } catch (error) {
      if (!(error instanceof AppError)) return next(error);
      setFlash(req, 'error', error.message);
    }
    res.redirect(`/product/${product.slug}#reviews`);
  });

  router.get('/cart', (req, res) => {
    const cart = buildCart(rt.db, req.session);
    res.render('cart', { title: 'Корзина', description: 'Корзина ZombieShop', cart });
  });

  router.post('/cart/add', (req, res, next) => {
    try {
      const variantId = Number(req.body.variantId);
      const product = rt.products.getBySlug(String(req.body.slug || ''));
      addToCart(rt.db, req.session, variantId, Number(req.body.qty) || 1);
      if (wantsJson(req)) return res.json({ ok: true, cart: buildCart(rt.db, req.session) });
      setFlash(req, 'ok', 'Товар добавлен в корзину — он уже ждёт воскрешения.');
      return res.redirect(safeBack(req.body.back, product ? `/product/${product.slug}` : '/catalog'));
    } catch (error) {
      if (!isUserFacingError(error)) return next(error);
      if (wantsJson(req)) return res.status(400).json({ ok: false, error: error.message });
      setFlash(req, 'error', error.message);
      return res.redirect(safeBack(req.body.back, '/catalog'));
    }
  });

  router.post('/cart/qty', (req, res, next) => {
    try {
      setCartQty(rt.db, req.session, Number(req.body.variantId), Number(req.body.qty));
      if (wantsJson(req)) return res.json({ ok: true, cart: buildCart(rt.db, req.session) });
      return res.redirect('/cart');
    } catch (error) {
      if (!isUserFacingError(error)) return next(error);
      setFlash(req, 'error', error.message);
      return res.redirect('/cart');
    }
  });

  router.post('/cart/remove', (req, res) => {
    removeFromCart(req.session, req.body.variantId);
    if (wantsJson(req)) return res.json({ ok: true, cart: buildCart(rt.db, req.session) });
    setFlash(req, 'ok', 'Товар убран из корзины.');
    return res.redirect('/cart');
  });

  router.post('/cart/promo', (req, res) => {
    const target = req.body.back ? safeBack(req.body.back, '/cart') : '/cart';
    const cart = buildCart(rt.db, req.session);
    const code = String(req.body.code || '').trim();
    if (!cart.items.length) {
      setFlash(req, 'error', 'Сначала добавьте товары в корзину');
      return res.redirect('/cart');
    }
    const result = evaluatePromo(rt.db, code, cart.subtotal);
    if (result.valid) {
      req.session.promoCode = result.code;
      setFlash(req, 'ok', `Промокод ${result.code} применён`);
    } else {
      setFlash(req, 'error', result.error);
    }
    return res.redirect(target);
  });

  router.post('/cart/promo/remove', (req, res) => {
    delete req.session.promoCode;
    setFlash(req, 'ok', 'Промокод убран.');
    res.redirect(safeBack(req.body.back, '/cart'));
  });

  router.get('/favorites', requireUser, (req, res) => {
    const items = rt.favorites.list(req.user.id);
    res.render('favorites', { title: 'Избранное', description: 'Избранные товары ZombieShop', items, favIds: new Set(items.map((i) => Number(i.id))) });
  });

  router.post('/favorites/toggle', requireUser, (req, res, next) => {
    try {
      const result = rt.favorites.toggle(req.user.id, Number(req.body.productId));
      if (wantsJson(req)) return res.json(result);
      if (result.notFound) setFlash(req, 'error', 'Товар не найден');
      else setFlash(req, 'ok', result.favorited ? 'Добавлено в избранное' : 'Убрано из избранного');
      return res.redirect(safeBack(req.body.back, '/favorites'));
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
