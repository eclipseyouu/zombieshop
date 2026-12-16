import express from 'express';
import { setFlash } from '../lib/flash.js';
import { asyncHandler, isUserFacingError, safeNext } from '../lib/http.js';
import { safeTokenEqual } from '../store/orders.js';
import { regenerateWith } from './auth.js';
import { AppError, NotFoundError } from '../lib/errors.js';
import { ORDER_STATUS_LABELS } from '../lib/format.js';

export function buildAdminRouter(rt) {
  const router = express.Router();

  function requireAdmin(req, res, next) {
    if (req.session && req.session.admin === true) return next();
    if (req.path.startsWith('/api/') || String(req.get('accept') || '').includes('application/json')) {
      return res.status(401).json({ ok: false, error: 'Требуется вход администратора', code: 'unauthorized' });
    }
    return res.redirect(`/admin/login?next=${encodeURIComponent(req.originalUrl)}`);
  }

  router.get('/login', (req, res) => {
    if (req.session.admin === true) return res.redirect('/admin');
    res.render('admin/login', { title: 'Вход в админку', description: 'Панель администратора ZombieShop', next: safeNext(req.query.next, '/admin'), error: null, bare: true });
  });

  router.post('/login', (req, res, next) => {
    const nextUrl = safeNext(req.body.next, '/admin');
    const password = String(req.body.password || '');
    if (!safeTokenEqual(password, rt.config.adminPassword)) {
      return res.status(401).render('admin/login', { title: 'Вход в админку', description: 'Панель администратора ZombieShop', next: nextUrl, error: 'Неверный пароль администратора', bare: true });
    }
    const patch = { admin: true };
    if (req.session.userId) patch.userId = req.session.userId;
    return regenerateWith(req, patch, (error) => {
      if (error) return next(error);
      setFlash(req, 'ok', 'Добро пожаловать в панель управления ZombieShop.');
      return res.redirect(nextUrl);
    });
  });

  router.post('/logout', (req, res, next) => {
    const patch = req.session.userId ? { userId: req.session.userId } : {};
    regenerateWith(req, patch, (error) => {
      if (error) return next(error);
      setFlash(req, 'ok', 'Вы вышли из админки.');
      res.redirect('/admin/login');
    });
  });

  router.use(requireAdmin);

  router.get('/', (req, res) => {
    const one = (sql) => rt.db.prepare(sql).get();
    const revenue = one("SELECT COALESCE(SUM(total_kopecks), 0) AS s FROM orders WHERE status IN ('paid', 'refund_pending')").s;
    const refunded = one("SELECT COALESCE(SUM(amount_kopecks), 0) AS s FROM refunds WHERE status = 'succeeded'").s;
    const stats = {
      revenue: Number(revenue),
      refunded: Number(refunded),
      ordersTotal: Number(one('SELECT COUNT(*) AS c FROM orders').c),
      paidOrders: Number(one("SELECT COUNT(*) AS c FROM orders WHERE status IN ('paid', 'refund_pending')").c),
      awaiting: Number(one("SELECT COUNT(*) AS c FROM orders WHERE status = 'awaiting_payment'").c),
      failed: Number(one("SELECT COUNT(*) AS c FROM orders WHERE status = 'payment_failed'").c),
      returnsPending: rt.returns.pendingCount(),
      chatUnread: rt.chat.unreadForAdmin(),
      webhooksTotal: Number(one('SELECT COUNT(*) AS c FROM webhook_events').c),
      webhooksRejected: Number(one("SELECT COUNT(*) AS c FROM webhook_events WHERE status = 'rejected'").c),
      duplicates: Number(one("SELECT COUNT(*) AS c FROM webhook_events WHERE result = 'duplicate'").c),
    };
    const recentOrders = rt.orders.listAll({ limit: 8 });
    const recentEvents = rt.db.prepare('SELECT * FROM webhook_events ORDER BY id DESC LIMIT 8').all();
    const recentReturns = rt.returns.listAll().slice(0, 5);
    res.render('admin/dashboard', {
      title: 'Админка — обзор', description: 'Панель администратора ZombieShop',
      stats, recentOrders, recentEvents, recentReturns, provider: rt.payments.provider, active: 'dashboard',
    });
  });

  router.get('/orders', (req, res) => {
    const status = typeof req.query.status === 'string' && ORDER_STATUS_LABELS[req.query.status] ? req.query.status : '';
    const orders = rt.orders.listAll({ status });
    res.render('admin/orders', {
      title: 'Админка — заказы', description: 'Заказы ZombieShop', orders, status, active: 'orders',
    });
  });

  router.get('/orders/:id', (req, res, next) => {
    const id = Number(req.params.id);
    const details = Number.isInteger(id) ? rt.orders.getDetails(id, { provider: rt.payments.provider }) : null;
    if (!details) return next(new NotFoundError('Заказ не найден'));
    res.render('admin/order', {
      title: `Админка — заказ ${details.order.public_id}`, description: 'Карточка заказа',
      details, order: details.order, returns: rt.returns.getForOrder(id), active: 'orders',
    });
  });

  router.post('/orders/:id/sync', asyncHandler(async (req, res, next) => {
    const order = rt.orders.getById(Number(req.params.id));
    if (!order) return next(new NotFoundError('Заказ не найден'));
    try {
      const result = await rt.payments.syncOrder(order.public_id);
      if (result.syncErrors.length) setFlash(req, 'error', `Синхронизация завершилась с ошибками: ${result.syncErrors.join('; ')}`);
      else setFlash(req, 'ok', `Синхронизация выполнена. Статус заказа: ${ORDER_STATUS_LABELS[result.order.status].label}.`);
    } catch (error) {
      if (!isUserFacingError(error)) return next(error);
      setFlash(req, 'error', `Не удалось выполнить синхронизацию: ${error.message}`);
    }
    return res.redirect(`/admin/orders/${order.id}`);
  }));

  router.post('/orders/:id/refund', asyncHandler(async (req, res, next) => {
    const order = rt.orders.getById(Number(req.params.id));
    if (!order) return next(new NotFoundError('Заказ не найден'));
    try {
      const result = await rt.payments.refundOrderByAdmin(order.id, { reason: String(req.body.reason || '').trim() || 'Возврат по решению администрации' });
      setFlash(req, 'ok', result.refund.status === 'succeeded'
        ? `Возврат ${Math.round(result.refund.amount_kopecks / 100)} ₽ выполнен.`
        : 'Возврат создан и ожидает подтверждения шлюза — нажмите «Сверить со шлюзом» через несколько секунд.');
    } catch (error) {
      if (!isUserFacingError(error)) return next(error);
      setFlash(req, 'error', `Возврат не выполнен: ${error.message}`);
    }
    return res.redirect(`/admin/orders/${order.id}`);
  }));

  router.get('/returns', (req, res) => {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : '';
    const returns = rt.returns.listAll({ status });
    res.render('admin/returns', { title: 'Админка — возвраты', description: 'Заявки на возврат', returns, status, active: 'returns' });
  });

  router.post('/returns/:id/approve', asyncHandler(async (req, res, next) => {
    try {
      const result = await rt.payments.approveReturn(Number(req.params.id), { adminComment: String(req.body.adminComment || '').trim() || null });
      setFlash(req, 'ok', result.refund.status === 'succeeded'
        ? 'Заявка одобрена, возврат выполнен.'
        : 'Заявка одобрена, возврат отправлен в шлюз и ожидает подтверждения.');
    } catch (error) {
      if (!isUserFacingError(error)) return next(error);
      setFlash(req, 'error', `Не удалось одобрить возврат: ${error.message}`);
    }
    return res.redirect('/admin/returns');
  }));

  router.post('/returns/:id/reject', (req, res, next) => {
    try {
      rt.payments.rejectReturn(Number(req.params.id), { adminComment: String(req.body.adminComment || '').trim() || null });
      setFlash(req, 'ok', 'Заявка на возврат отклонена, заказ снова в статусе «Оплачен».');
    } catch (error) {
      if (!isUserFacingError(error)) return next(error);
      setFlash(req, 'error', `Не удалось отклонить заявку: ${error.message}`);
    }
    return res.redirect('/admin/returns');
  });

  router.get('/promos', (req, res) => {
    res.render('admin/promos', { title: 'Админка — промокоды', description: 'Промокоды ZombieShop', promos: rt.promos.list(), active: 'promos' });
  });

  router.post('/promos', (req, res, next) => {
    try {
      rt.promos.create({
        code: req.body.code, discountType: req.body.discountType, value: req.body.value,
        minAmount: req.body.minAmount, maxUses: req.body.maxUses, validUntil: req.body.validUntil || null,
      });
      setFlash(req, 'ok', 'Промокод создан.');
    } catch (error) {
      if (!(error instanceof AppError)) return next(error);
      setFlash(req, 'error', error.message);
    }
    res.redirect('/admin/promos');
  });

  router.post('/promos/:id/toggle', (req, res) => {
    const promo = rt.promos.setActive(Number(req.params.id), req.body.isActive === '1');
    setFlash(req, 'ok', promo ? `Промокод ${promo.code} ${promo.is_active ? 'включён' : 'выключен'}.` : 'Промокод не найден.');
    res.redirect('/admin/promos');
  });

  router.post('/promos/:id/delete', (req, res) => {
    rt.promos.remove(Number(req.params.id));
    setFlash(req, 'ok', 'Промокод удалён.');
    res.redirect('/admin/promos');
  });

  router.get('/chats', (req, res) => {
    res.render('admin/chats', { title: 'Админка — чаты', description: 'Чат поддержки ZombieShop', threads: rt.chat.threads(), active: 'chats' });
  });

  router.get('/chats/:id', (req, res, next) => {
    const id = Number(req.params.id);
    const thread = rt.chat.getThread(id);
    if (!thread) return next(new NotFoundError('Диалог не найден'));
    rt.chat.markCustomerRead(id);
    const messages = rt.chat.messages(id);
    const meta = rt.chat.threads().find((t) => Number(t.id) === id) || null;
    res.render('admin/chat', {
      title: `Админка — диалог #${id}`, description: 'Диалог с покупателем', thread, meta, messages, active: 'chats',
    });
  });

  router.post('/chats/:id/messages', (req, res, next) => {
    const id = Number(req.params.id);
    const thread = rt.chat.getThread(id);
    if (!thread) return next(new NotFoundError('Диалог не найден'));
    try {
      rt.chat.postSupportMessage(id, req.body.body);
    } catch (error) {
      if (!(error instanceof AppError)) return next(error);
      setFlash(req, 'error', error.message);
    }
    res.redirect(`/admin/chats/${id}#bottom`);
  });

  router.get('/api/chats/:id/messages', (req, res) => {
    const id = Number(req.params.id);
    const thread = rt.chat.getThread(id);
    if (!thread) return res.status(404).json({ ok: false, error: 'Диалог не найден' });
    rt.chat.markCustomerRead(id);
    const after = Number(req.query.after) || 0;
    return res.json({ ok: true, messages: rt.chat.messages(id, after) });
  });

  router.get('/webhooks', (req, res) => {
    const status = ['processed', 'rejected', 'ignored', 'duplicate'].includes(req.query.status) ? req.query.status : '';
    const all = rt.db.prepare('SELECT * FROM webhook_events ORDER BY id DESC LIMIT 200').all();
    const events = status ? all.filter((e) => e.status === status) : all;
    res.render('admin/webhooks', { title: 'Админка — вебхуки', description: 'Журнал вебхуков платёжного шлюза', events, status, active: 'webhooks' });
  });

  return router;
}
