import express from 'express';
import { AppError } from '../utils/errors.js';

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

export function createCartApiRouter({ services }) {
  const router = express.Router();
  const { cartService, favorites } = services;

  router.get('/cart', asyncSafe((req, res) => {
    res.json({ success: true, cart: cartService.getCart(req) });
  }));

  router.post('/cart/items', asyncSafe((req, res) => {
    const variantId = Number(req.body?.variantId);
    const quantity = req.body?.quantity === undefined ? 1 : Number(req.body.quantity);
    if (!Number.isInteger(variantId) || variantId <= 0) throw new AppError('INVALID_VARIANT', 'Некорректный товар', 400);
    const result = cartService.addItem(req, variantId, quantity);
    const cart = cartService.getCart(req);
    res.json({ success: true, ...result, cart, message: 'Товар добавлен в корзину' });
  }));

  router.patch('/cart/items/:id', asyncSafe((req, res) => {
    const result = cartService.updateItem(req, req.params.id, req.body?.quantity);
    res.json({ success: true, ...result, cart: cartService.getCart(req) });
  }));

  router.delete('/cart/items/:id', asyncSafe((req, res) => {
    cartService.removeItem(req, req.params.id);
    res.json({ success: true, cart: cartService.getCart(req) });
  }));

  router.delete('/cart', asyncSafe((req, res) => {
    cartService.clear(req);
    res.json({ success: true, cart: cartService.getCart(req), message: 'Корзина очищена' });
  }));

  router.post('/cart/promo', asyncSafe((req, res) => {
    const result = cartService.applyPromo(req, req.body?.code);
    res.json({
      success: true,
      promo: { code: result.code, discount: result.discount, message: result.message },
      cart: cartService.getCart(req)
    });
  }));

  router.delete('/cart/promo', asyncSafe((req, res) => {
    cartService.removePromo(req);
    res.json({ success: true, cart: cartService.getCart(req) });
  }));

  router.post('/favorites/:productId', asyncSafe((req, res) => {
    const result = favorites.toggle(req, Number(req.params.productId));
    res.json({ success: true, favorited: result.favorited, favoritesCount: favorites.count(req) });
  }));

  return router;
}

export function createCartPagesRouter({ services }) {
  const router = express.Router();
  router.get('/cart', (req, res) => {
    const cart = services.cartService.getCart(req);
    const favIds = services.favorites.listIds(req);
    res.render('cart', {
      title: 'Корзина — ZombieShop',
      metaDescription: 'Корзина покупок ZombieShop.',
      cart,
      favIds,
      pageClass: 'page-cart'
    });
  });
  return router;
}
