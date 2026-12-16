import express from 'express';
import { requireUser } from '../lib/http.js';
import { ORDER_STATUS_LABELS, PAYMENT_STATUS_LABELS, RETURN_STATUS_LABELS, REFUND_STATUS_LABELS } from '../lib/format.js';

export function buildAccountRouter(rt) {
  const router = express.Router();

  router.get('/account', requireUser, (req, res) => {
    const orders = rt.orders.listByUser(req.user.id);
    const returns = rt.returns.listByUser(req.user.id);
    const reviews = rt.reviews.listByUser(req.user.id).map((review) => ({
      ...review,
      product: { id: review.product_id, title: review.product_title, slug: review.product_slug, cover: review.product_cover },
    }));
    res.render('account', {
      title: 'Личный кабинет',
      description: 'Личный кабинет ZombieShop: заказы, коды активации, возвраты и отзывы.',
      orders, returns, reviews,
      labels: { ORDER_STATUS_LABELS, PAYMENT_STATUS_LABELS, RETURN_STATUS_LABELS, REFUND_STATUS_LABELS },
    });
  });

  return router;
}
