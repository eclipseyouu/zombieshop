import express from 'express';
import { AppError } from '../utils/errors.js';
import { setFlash } from '../middleware/flash.js';
import { createRateLimiter } from '../middleware/session.js';

function safeNext(value, fallback = '/account') {
  const next = String(value || '');
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback;
  if (next.startsWith('/login') || next.startsWith('/register') || next.startsWith('/api/')) return fallback;
  return next;
}

export function createAuthRouter({ services, config }) {
  const router = express.Router();
  const { authService, sessions, users } = services;

  const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 40,
    message: 'Слишком много попыток входа.'
  });
  const registerLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 30,
    message: 'Слишком много попыток регистрации.'
  });

  router.get('/login', (req, res) => {
    if (req.user) return res.redirect('/account');
    const next = safeNext(req.query.next, '/account');
    res.render('auth/login', {
      title: 'Вход в аккаунт — ZombieShop',
      metaDescription: 'Войдите в личный кабинет ZombieShop, чтобы видеть историю заказов и сохранённые коды.',
      email: '',
      next,
      error: null,
      pageClass: 'page-auth'
    });
  });

  router.post('/login', loginLimiter, async (req, res, next) => {
    const nextPath = safeNext(req.body?.next, '/account');
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const remember = ['1', 'on', 'true'].includes(String(req.body?.remember || ''));
    try {
      if (!email || !password) throw new AppError('REQUIRED_FIELDS', 'Введите email и пароль', 400);
      const user = await authService.login({ email, password });
      await authService.authenticate(req, res, user, { remember });
      setFlash(res, 'success', `С возвращением, ${user.name}!`);
      return res.redirect(nextPath);
    } catch (error) {
      if (error instanceof AppError && [400, 401, 403].includes(error.status)) {
        return res.status(error.status === 403 ? 403 : 401).render('auth/login', {
          title: 'Вход в аккаунт — ZombieShop',
          metaDescription: 'Войдите в личный кабинет ZombieShop.',
          email,
          next: nextPath,
          error: error.message,
          pageClass: 'page-auth'
        });
      }
      return next(error);
    }
  });

  router.get('/register', (req, res) => {
    if (req.user) return res.redirect('/account');
    const next = safeNext(req.query.next, '/account');
    res.render('auth/register', {
      title: 'Регистрация — ZombieShop',
      metaDescription: 'Создайте аккаунт ZombieShop, чтобы хранить заказы и цифровые коды в одном месте.',
      values: { name: '', email: '' },
      next,
      error: null,
      pageClass: 'page-auth'
    });
  });

  router.post('/register', registerLimiter, async (req, res, next) => {
    const nextPath = safeNext(req.body?.next, '/account');
    const values = {
      name: String(req.body?.name || '').trim(),
      email: String(req.body?.email || '').trim().toLowerCase()
    };
    try {
      const user = await authService.register({
        name: values.name,
        email: values.email,
        password: req.body?.password,
        confirmPassword: req.body?.confirmPassword,
        acceptTerms: ['1', 'on', 'true'].includes(String(req.body?.acceptTerms || ''))
      });
      await authService.authenticate(req, res, user);
      setFlash(res, 'success', `Аккаунт создан. Добро пожаловать, ${user.name}!`);
      return res.redirect(nextPath);
    } catch (error) {
      if (error instanceof AppError && [400, 409].includes(error.status)) {
        return res.status(error.status === 409 ? 409 : 400).render('auth/register', {
          title: 'Регистрация — ZombieShop',
          metaDescription: 'Создайте аккаунт ZombieShop.',
          values,
          next: nextPath,
          error: error.message,
          pageClass: 'page-auth'
        });
      }
      return next(error);
    }
  });

  router.post('/logout', (req, res) => {
    if (req.sessionId) sessions.delete(req.sessionId);
    const created = authService.createSession({ userId: null });
    authService.setSessionCookie(res, created.id, config.sessionTtlHours);
    setFlash(res, 'success', 'Вы вышли из аккаунта.');
    res.redirect('/');
  });

  return router;
}

export function createAccountRouter({ services }) {
  const router = express.Router();
  const { authService, sessions, users, orderService, favoriteService, reviewService, refundService, supportService, paymentService } = services;

  function requireAuth(req, res, next) {
    if (req.user) return next();
    const nextPath = req.method === 'GET' ? req.originalUrl : '';
    return res.redirect(`/login${nextPath ? `?next=${encodeURIComponent(nextPath)}` : ''}`);
  }

  router.use(['/account', '/account/*'], requireAuth);

  router.get('/account', (req, res) => {
    const stats = users.getStats(req.user.id);
    const recentOrders = orderService.listForUser(req.user.id).slice(0, 3);
    const keysCount = stats.keysCount;
    res.render('account/index', {
      title: 'Личный кабинет — ZombieShop',
      metaDescription: 'Личный кабинет ZombieShop.',
      stats,
      recentOrders,
      keysCount,
      activeTab: 'overview',
      pageClass: 'page-account'
    });
  });

  router.post('/account/profile', (req, res, next) => {
    try {
      const updated = authService.updateProfile(req.user.id, { name: req.body?.name });
      req.user = updated;
      setFlash(res, 'success', 'Имя профиля обновлено.');
      res.redirect('/account');
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, error.message, 'error');
        res.redirect('/account');
        return;
      }
      next(error);
    }
  });

  router.post('/account/password', async (req, res, next) => {
    try {
      await authService.changePassword(req.user.id, {
        currentPassword: req.body?.currentPassword,
        newPassword: req.body?.newPassword,
        confirmPassword: req.body?.confirmPassword
      });
      const freshUser = users.findById(req.user.id);
      sessions.deleteByUser(req.user.id);
      await authService.authenticate(req, res, freshUser, { remember: false });
      setFlash(res, 'success', 'Пароль изменён. Другие сессии завершены.');
      res.redirect('/account');
    } catch (error) {
      if (error instanceof AppError && [400, 404].includes(error.status)) {
        setFlash(res, error.message, 'error');
        res.redirect('/account#password');
        return;
      }
      next(error);
    }
  });

  router.get('/account/orders', (req, res) => {
    const orders = orderService.listForUser(req.user.id);
    res.render('account/orders', {
      title: 'Мои заказы — ZombieShop',
      metaDescription: 'История заказов ZombieShop.',
      orders,
      activeTab: 'orders',
      pageClass: 'page-account'
    });
  });

  router.get('/account/orders/:publicId', (req, res) => {
    res.redirect(`/order/${encodeURIComponent(req.params.publicId)}`);
  });

  router.get('/account/keys', (req, res) => {
    const keys = services.db.prepare(`
      SELECT d.id, d.key_code, d.created_at, d.unit_index, oi.product_name, oi.variant_title,
        o.order_number, o.public_id AS order_public_id, o.status AS order_status, o.paid_at,
        p.slug AS product_slug, p.activation_instructions
      FROM deliveries d
      JOIN orders o ON o.id = d.order_id
      JOIN order_items oi ON oi.id = d.order_item_id
      JOIN products p ON p.id = oi.product_id
      WHERE o.user_id = ? ORDER BY d.id DESC
    `).all(req.user.id);
    res.render('account/keys', {
      title: 'Мои ключи — ZombieShop',
      metaDescription: 'Полученные цифровые коды ZombieShop.',
      keys,
      activeTab: 'keys',
      pageClass: 'page-account'
    });
  });

  router.get('/account/reviews', (req, res) => {
    const reviews = services.reviewRepo.listByUser(req.user.id);
    res.render('account/reviews', {
      title: 'Мои отзывы — ZombieShop',
      metaDescription: 'Отзывы пользователя ZombieShop.',
      reviews,
      activeTab: 'reviews',
      pageClass: 'page-account'
    });
  });

  router.post('/account/reviews/:id', (req, res, next) => {
    try {
      const reviewId = Number(req.params.id);
      if (req.body?._action === 'delete') {
        reviewService.delete(req.user.id, reviewId);
        setFlash(res, 'success', 'Отзыв удалён.');
      } else {
        reviewService.update(req.user.id, reviewId, { rating: req.body?.rating, text: req.body?.text });
        setFlash(res, 'success', 'Отзыв обновлён.');
      }
      res.redirect('/account/reviews');
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, error.message, 'error');
        res.redirect('/account/reviews');
        return;
      }
      next(error);
    }
  });

  router.get('/account/refunds', (req, res) => {
    const requests = refundService.listRequests('').filter((r) => r.user_id === req.user.id);
    res.render('account/refunds', {
      title: 'Мои возвраты — ZombieShop',
      metaDescription: 'Заявки на возврат ZombieShop.',
      requests,
      activeTab: 'refunds',
      pageClass: 'page-account'
    });
  });

  return router;
}
