import express from 'express';
import crypto from 'node:crypto';
import { AppError } from '../utils/errors.js';
import { setFlash } from '../middleware/flash.js';
import { REFUND_REASONS } from '../services/RefundService.js';

function asyncSafe(handler) {
  return (req, res, next) => {
    try {
      const result = handler(req, res, next);
      if (result && typeof result.catch === 'function') result.catch(next);
    } catch (error) {
      next(error);
    }
  };
}

function safeOrderRedirect(publicId) {
  return `/order/${encodeURIComponent(publicId)}`;
}

export function createOrdersRouter({ services, config }) {
  const router = express.Router();
  const { cartService, orderService, paymentService, refundService, favorites, reviews } = services;

  router.get('/checkout', (req, res) => {
    const cart = cartService.getCart(req);
    if (!cart.items.length) {
      setFlash(res, 'error', 'Корзина пуста — добавьте товары перед оформлением заказа.');
      return res.redirect('/cart');
    }
    if (cart.hasBlockingIssues) {
      setFlash(res, 'error', cart.issues[0] || 'Некоторые товары недоступны в выбранном количестве. Обновите корзину.');
      return res.redirect('/cart');
    }
    return res.render('checkout', {
      title: 'Оформление заказа — ZombieShop',
      metaDescription: 'Оформление и оплата заказа в ZombieShop.',
      cart,
      idempotencyKey: crypto.randomUUID(),
      favIds: favorites.listIds(req),
      pageClass: 'page-checkout'
    });
  });

  router.post('/api/orders', asyncSafe((req, res) => {
    const body = req.body || {};
    const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
    const existingOrder = idempotencyKey ? orderService.orders.findByIdempotencyKey(idempotencyKey) : null;
    if (body.promoCode && !existingOrder) {
      const current = cartService.getCart(req);
      if (!current.promo || current.promo.code.toUpperCase() !== String(body.promoCode).trim().toUpperCase()) {
        cartService.applyPromo(req, body.promoCode);
      }
    }
    const { order, reused } = orderService.createOrder(req, {
      email: body.email,
      customerName: body.customerName,
      idempotencyKey,
      testPayment: body.testPayment === true
    });
    res.status(reused ? 200 : 201).json({
      success: true,
      reused,
      order: {
        public_id: order.public_id,
        order_number: order.order_number,
        status: order.status,
        total: order.total,
        is_test: Boolean(order.is_test),
        email: order.email
      },
      redirect_url: safeOrderRedirect(order.public_id)
    });
  }));

  router.post('/api/orders/:publicId/pay', asyncSafe(async (req, res) => {
    const order = orderService.getByPublicId(req.params.publicId, req);
    if (['paid', 'fulfilled', 'refund_pending', 'refunded'].includes(order.status)) {
      return res.json({ success: true, already_paid: true, redirect_url: safeOrderRedirect(order.public_id) });
    }
    if (!orderService.getView(order).canPay) {
      throw new AppError('ORDER_NOT_PAYABLE', 'Этот заказ нельзя оплатить. Оформите новый заказ.', 409);
    }
    let result;
    try {
      result = await paymentService.payOrder(order);
    } catch (error) {
      if (error instanceof AppError && error.code === 'INSUFFICIENT_STOCK') {
        throw error;
      }
      throw error;
    }
    return res.json({
      success: true,
      resumed: Boolean(result.resumed),
      payment_status: result.payment.status,
      confirmation_url: result.confirmationUrl || null,
      redirect_url: result.confirmationUrl || safeOrderRedirect(order.public_id)
    });
  }));

  router.post('/api/orders/:publicId/cancel', asyncSafe(async (req, res) => {
    const order = orderService.getByPublicId(req.params.publicId, req);
    const updated = await paymentService.cancelPendingOrder(order);
    res.json({ success: true, status: updated.status, redirect_url: safeOrderRedirect(order.public_id) });
  }));

  router.post('/api/orders/:publicId/refund', asyncSafe((req, res) => {
    const request = refundService.requestRefund({
      orderPublicId: req.params.publicId,
      req,
      reasonCode: req.body?.reasonCode,
      comment: req.body?.comment
    });
    res.status(201).json({ success: true, request, redirect_url: `${safeOrderRedirect(req.params.publicId)}?refund=requested` });
  }));

  router.get('/api/orders/:publicId/status', asyncSafe((req, res) => {
    const order = orderService.getByPublicId(req.params.publicId, req);
    const latest = paymentService.paymentsRepo.getLatestForOrder(order.id);
    res.json({
      success: true,
      order_status: order.status,
      payment_status: latest ? latest.status : null,
      paid: ['paid', 'fulfilled', 'refund_pending', 'refunded'].includes(order.status)
    });
  }));

  // HTML form fallback for refund requests
  router.post('/order/:publicId/refund', (req, res, next) => {
    try {
      refundService.requestRefund({
        orderPublicId: req.params.publicId,
        req,
        reasonCode: req.body?.reasonCode,
        comment: req.body?.comment
      });
      setFlash(res, 'success', 'Заявка на возврат отправлена. Администратор рассмотрит её в ближайшее время.');
      res.redirect(`${safeOrderRedirect(req.params.publicId)}#refund`);
    } catch (error) {
      if (error instanceof AppError) {
        setFlash(res, 'error', error.message);
        res.redirect(`${safeOrderRedirect(req.params.publicId)}#refund`);
        return;
      }
      next(error);
    }
  });

  router.get('/payment/return', asyncSafe(async (req, res) => {
    const publicId = String(req.query.order || '');
    if (!publicId) {
      setFlash(res, 'error', 'Не указан заказ для возврата с оплаты.');
      return res.redirect('/account/orders');
    }
    try {
      const order = orderService.getByPublicId(publicId, req);
      await paymentService.syncFromReturn(order.public_id, req);
      return res.redirect(`${safeOrderRedirect(order.public_id)}?payment=return`);
    } catch (error) {
      setFlash(res, 'error', 'Не удалось найти заказ после возврата с оплаты.');
      return res.redirect('/');
    }
  }));

  router.get('/order/:publicId', (req, res, next) => {
    try {
      const view = orderService.getViewByPublicId(req.params.publicId, req);
      const paymentReturn = req.query.payment === 'return';
      const isOwner = Boolean(req.user && view.order.user_id === req.user.id);
      const isPaid = ['paid', 'fulfilled'].includes(view.order.status);
      const reviewItems = [];
      if (isOwner && isPaid) {
        const seenProducts = new Set();
        for (const item of view.items) {
          if (seenProducts.has(item.product_id)) continue;
          seenProducts.add(item.product_id);
          const eligibility = reviews.canReview(req.user.id, item.product_id);
          if (eligibility.canReview || eligibility.reason === 'ALREADY_REVIEWED') {
            reviewItems.push({ item, eligibility });
          }
        }
      }
      res.render('order', {
        title: `Заказ ${view.order.order_number} — ZombieShop`,
        metaDescription: 'Статус заказа и цифровые коды ZombieShop.',
        view,
        paymentReturn,
        refundReasons: REFUND_REASONS,
        isOwner,
        isAdmin: req.user?.role === 'admin',
        reviewItems,
        reviewLoginRequired: isPaid && !req.user,
        favIds: favorites.listIds(req),
        pageClass: 'page-order'
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
