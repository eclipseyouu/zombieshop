import express from 'express';
import { buildCart, clearCart } from '../store/cart.js';
import { createOrder } from '../store/orders.js';
import { setFlash } from '../lib/flash.js';
import { asyncHandler, requireUser, isUserFacingError, safeBack } from '../lib/http.js';
import { AppError, NotFoundError, ForbiddenError } from '../lib/errors.js';
import { ORDER_STATUS_LABELS, PAYMENT_STATUS_LABELS, RETURN_STATUS_LABELS, REFUND_STATUS_LABELS } from '../lib/format.js';

function orderUrl(order, token) {
  return `/order/${encodeURIComponent(order.public_id)}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}

function flattenKeys(details) {
  const keys = [];
  for (const item of details.items) {
    for (const key of item.keys) keys.push({ code: key.code, title: item.title, variantLabel: item.variant_label });
  }
  return keys;
}

export function buildCheckoutRouter(rt) {
  const router = express.Router();

  function loadOrder(req) {
    const order = rt.orders.getByPublicId(req.params.publicId);
    const token = (req.query && req.query.token) || (req.body && req.body.token) || null;
    if (!order || !rt.orders.hasAccess(order, { user: req.user, token })) {
      throw new NotFoundError('Заказ не найден или ссылка доступа устарела');
    }
    return { order, token };
  }

  router.get('/checkout', (req, res) => {
    const cart = buildCart(rt.db, req.session);
    if (cart.items.length === 0) {
      setFlash(req, 'info', 'Корзина пуста — добавьте хотя бы один товар.');
      return res.redirect('/cart');
    }
    return res.render('checkout', {
      title: 'Оформление заказа',
      description: 'Оформление заказа в ZombieShop: укажите e-mail для получения кодов и перейдите к оплате.',
      cart,
      values: { email: req.user ? req.user.email : '', name: req.user ? req.user.name || '' : '' },
      errors: {},
    });
  });

  router.post('/checkout', (req, res, next) => {
    const cart = buildCart(rt.db, req.session);
    if (cart.items.length === 0) {
      setFlash(req, 'info', 'Корзина пуста — добавьте хотя бы один товар.');
      return res.redirect('/cart');
    }
    const values = { email: String(req.body.email || '').trim(), name: String(req.body.name || '').trim() };
    try {
      const order = createOrder(rt.db, {
        userId: req.user ? req.user.id : null,
        email: values.email,
        name: values.name,
        items: cart.items,
        promoCode: cart.promo.valid ? cart.promo.code : null,
      });
      clearCart(req.session);
      return res.redirect(orderUrl(order, order.access_token));
    } catch (error) {
      if (!(error instanceof AppError)) return next(error);
      setFlash(req, 'error', error.message);
      return res.redirect('/checkout');
    }
  });

  router.get('/order/:publicId', (req, res) => {
    const { order, token } = loadOrder(req);
    const details = rt.orders.getDetails(order.id, { provider: rt.payments.provider });
    res.render('order', {
      title: `Заказ ${order.public_id}`,
      description: 'Страница заказа ZombieShop: статус оплаты, коды активации и возврат.',
      order, token, details,
      keys: flattenKeys(details),
      canRequestReturn: Boolean(req.user && order.user_id && Number(order.user_id) === Number(req.user.id) && order.status === 'paid'),
      isOwner: Boolean(req.user && order.user_id && Number(order.user_id) === Number(req.user.id)),
      latestPayment: details.payments.length ? details.payments[details.payments.length - 1] : null,
      pendingReturn: details.returnRequests.find((r) => r.status === 'pending') || null,
      labels: { ORDER_STATUS_LABELS, PAYMENT_STATUS_LABELS, RETURN_STATUS_LABELS, REFUND_STATUS_LABELS },
    });
  });

  router.post('/order/:publicId/pay', asyncHandler(async (req, res) => {
    const { order, token } = loadOrder(req);
    try {
      const result = await rt.payments.startPayment(order.public_id);
      if (result.alreadyPaid) {
        setFlash(req, 'ok', 'Заказ уже оплачен — коды ждут вас на странице заказа.');
        return res.redirect(orderUrl(order, token));
      }
      if (result.reused && result.payment.confirmation_url) {
        return res.redirect(result.payment.confirmation_url);
      }
      if (result.payment && result.payment.confirmation_url) {
        return res.redirect(result.payment.confirmation_url);
      }
      setFlash(req, 'error', 'Платёжный шлюз не вернул ссылку на оплату. Попробуйте ещё раз.');
      return res.redirect(orderUrl(order, token));
    } catch (error) {
      if (!isUserFacingError(error)) throw error;
      setFlash(req, 'error', error.message);
      return res.redirect(orderUrl(order, token));
    }
  }));

  router.post('/order/:publicId/sync', asyncHandler(async (req, res) => {
    const { order, token } = loadOrder(req);
    let result;
    try {
      result = await rt.payments.syncOrder(order.public_id);
    } catch (error) {
      setFlash(req, 'error', 'Не удалось связаться с платёжным шлюзом. Попробуйте ещё раз через минуту.');
      return res.redirect(orderUrl(order, token));
    }
    const fresh = result ? result.order : order;
    const payment = rt.orders.getDetails(order.id, { provider: rt.payments.provider }).payments.slice(-1)[0];
    if (fresh.status === 'paid') {
      setFlash(req, 'ok', 'Оплата подтверждена! Коды активации уже на странице заказа.');
    } else if (fresh.status === 'refunded') {
      setFlash(req, 'ok', 'Возврат выполнен — деньги вернулись тем же способом, которым вы платили.');
    } else if (fresh.status === 'refund_pending') {
      setFlash(req, 'info', 'Возврат по заказу сейчас в обработке.');
    } else if (fresh.status === 'awaiting_payment') {
      setFlash(req, 'info', payment && payment.status === 'pending'
        ? 'Платёж ещё обрабатывается шлюзом. Проверьте статус через минуту.'
        : 'Платёж пока не подтверждён. Если вы уже оплатили — подождите немного и проверьте ещё раз.');
    } else if (fresh.status === 'payment_failed') {
      setFlash(req, 'error', `Оплата не прошла${payment && payment.error_message ? `: ${payment.error_message}` : ''}. Можно попробовать ещё раз.`);
    } else {
      setFlash(req, 'info', 'Статус заказа обновлён.');
    }
    return res.redirect(orderUrl(fresh, token));
  }));

  router.get('/pay/return', asyncHandler(async (req, res) => {
    const order = rt.orders.getByPublicId(req.query.order);
    const token = typeof req.query.token === 'string' ? req.query.token : null;
    if (!order || !rt.orders.hasAccess(order, { user: req.user, token })) {
      throw new NotFoundError('Заказ не найден или ссылка доступа устарела');
    }
    try {
      await rt.payments.syncOrder(order.public_id);
    } catch {
      // страница возврата не должна падать из-за недоступности шлюза — статус подтянет опрос
    }
    const fresh = rt.orders.getByPublicId(order.public_id);
    const details = rt.orders.getDetails(fresh.id, { provider: rt.payments.provider });
    const statusQuery = new URLSearchParams({ order: fresh.public_id });
    if (token) statusQuery.set('token', token);
    res.render('pay-return', {
      title: 'Возвращение с оплаты',
      description: 'Проверяем статус оплаты заказа ZombieShop.',
      order: fresh, token, details,
      keys: flattenKeys(details),
      pollUrl: `/api/orders/${encodeURIComponent(fresh.public_id)}/status?${statusQuery.toString()}`,
      orderHref: orderUrl(fresh, token),
    });
  }));

  router.get('/api/orders/:publicId/status', asyncHandler(async (req, res) => {
    const order = rt.orders.getByPublicId(req.params.publicId);
    const token = (req.query && req.query.token) || req.get('x-order-token') || null;
    if (!order || !rt.orders.hasAccess(order, { user: req.user, token })) {
      return res.status(404).json({ ok: false, error: 'Заказ не найден или ссылка доступа устарела' });
    }
    let syncErrors = [];
    try {
      const synced = await rt.payments.syncOrder(order.public_id);
      syncErrors = synced ? synced.syncErrors : [];
    } catch (error) {
      syncErrors = [error.message];
    }
    const fresh = rt.orders.getByPublicId(order.public_id);
    const details = rt.orders.getDetails(fresh.id, { provider: rt.payments.provider });
    const latestPayment = details.payments.slice(-1)[0] || null;
    const label = ORDER_STATUS_LABELS[fresh.status] || { label: fresh.status, tone: 'muted' };
    return res.json({
      ok: true,
      publicId: fresh.public_id,
      status: fresh.status,
      statusLabel: label.label,
      tone: label.tone,
      paid: fresh.status === 'paid',
      paymentStatus: latestPayment ? latestPayment.status : null,
      paymentStatusLabel: latestPayment ? (PAYMENT_STATUS_LABELS[latestPayment.status] || {}).label || latestPayment.status : null,
      paymentError: latestPayment ? latestPayment.error_message : null,
      keys: flattenKeys(details).map((k) => k.code),
      syncErrors,
      updatedAt: fresh.updated_at,
    });
  }));

  router.post('/order/:publicId/return', requireUser, (req, res, next) => {
    const order = rt.orders.getByPublicId(req.params.publicId);
    if (!order) return next(new NotFoundError('Заказ не найден'));
    try {
      rt.payments.requestReturn({
        orderPublicId: order.public_id,
        userId: req.user.id,
        reason: String(req.body.reason || '').trim(),
        comment: String(req.body.comment || '').trim(),
      });
      setFlash(req, 'ok', 'Заявка на возврат отправлена. Оператор рассмотрит её, а деньги вернутся тем же способом, которым вы платили.');
    } catch (error) {
      if (!isUserFacingError(error)) return next(error);
      if (error.code === 'forbidden') return next(new ForbiddenError('Оформить возврат может только владелец заказа'));
      setFlash(req, 'error', error.message);
    }
    return res.redirect(orderUrl(order, null));
  });

  return router;
}
