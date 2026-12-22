import { AppError } from '../utils/errors.js';

export class CartService {
  constructor(db, cartRepository, promoService) {
    this.db = db;
    this.repo = cartRepository;
    this.promoService = promoService;
  }

  getOrCreateCart({ userId = null, sessionId = null }) {
    if (userId) {
      const existing = this.repo.findByUser(userId);
      if (existing) return existing;
      // If the user already had a guest cart in this session, adopt it.
      if (sessionId) {
        const guest = this.repo.findBySession(sessionId);
        if (guest) {
          this.repo.db.prepare('UPDATE carts SET user_id = ?, session_id = NULL, updated_at = ? WHERE id = ?')
            .run(userId, new Date().toISOString(), guest.id);
          return this.repo.findById(guest.id);
        }
      }
      return this.repo.create({ userId });
    }
    if (!sessionId) throw new AppError('SESSION_REQUIRED', 'Не удалось определить сессию', 400);
    const existing = this.repo.findBySession(sessionId);
    if (existing) return existing;
    return this.repo.create({ sessionId });
  }

  getCartForRequest(req) {
    const userId = req.user?.id || null;
    const sessionId = req.sessionId;
    return this.getOrCreateCart({ userId, sessionId });
  }

  buildView(cart, { userId = null, email = '' } = {}) {
    const rows = this.repo.getItems(cart.id);
    const items = [];
    let subtotal = 0;
    let count = 0;
    const issues = [];

    for (const row of rows) {
      const available = Math.max(0, row.stock - row.reserved);
      const variantActive = Boolean(row.variant_active) && Boolean(row.product_active);
      const isAvailable = variantActive && available > 0;
      const stockExceeded = isAvailable && row.quantity > available;
      const billableQuantity = isAvailable ? Math.min(row.quantity, available) : 0;
      const lineTotal = row.price * billableQuantity;
      if (!isAvailable) {
        issues.push(`Товар «${row.product_name}» (${row.variant_title}) сейчас недоступен и не учитывается в сумме.`);
      } else if (stockExceeded) {
        issues.push(`«${row.product_name}» (${row.variant_title}): в наличии только ${available} шт., уменьшите количество.`);
      }
      subtotal += lineTotal;
      count += billableQuantity;
      items.push({
        id: row.id,
        variantId: row.variant_id,
        productId: row.product_id,
        productSlug: row.product_slug,
        productName: row.product_name,
        categoryName: row.category_name,
        categorySlug: row.category_slug,
        variantTitle: row.variant_title,
        variantType: row.variant_type,
        price: row.price,
        oldPrice: row.old_price && row.old_price > row.price ? row.old_price : null,
        quantity: row.quantity,
        billableQuantity,
        available,
        stockExceeded,
        isAvailable,
        lineTotal,
        brandKey: row.brand_key,
        brandMark: row.brand_mark,
        color1: row.color1,
        color2: row.color2,
        watermark: row.watermark
      });
    }

    let promo = null;
    let discount = 0;
    if (cart.promo_code) {
      const validation = this.promoService.validate(cart.promo_code, subtotal, { userId, email });
      promo = {
        code: cart.promo_code,
        valid: validation.ok,
        message: validation.ok ? validation.message : validation.message,
        discount: validation.ok ? validation.discount : 0
      };
      if (validation.ok) discount = validation.discount;
    }
    const total = Math.max(0, subtotal - discount);
    return {
      cartId: cart.id,
      items,
      count,
      rawCount: rows.reduce((acc, r) => acc + r.quantity, 0),
      subtotal,
      discount,
      total,
      promoCode: cart.promo_code || null,
      promo,
      issues,
      hasBlockingIssues: rows.some((row) => {
        const available = Math.max(0, row.stock - row.reserved);
        const active = Boolean(row.variant_active) && Boolean(row.product_active);
        return !active || available <= 0 || row.quantity > available;
      })
    };
  }

  getCart(req) {
    const cart = this.getCartForRequest(req);
    return this.buildView(cart, { userId: req.user?.id || null, email: req.user?.email || '' });
  }

  assertVariantPurchasable(variantId, quantity) {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new AppError('INVALID_QUANTITY', 'Количество должно быть положительным целым числом', 400);
    }
    const variant = this.db.prepare(`
      SELECT v.*, p.name AS product_name, p.is_active AS product_active
      FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?
    `).get(variantId);
    if (!variant || !variant.is_active || !variant.product_active) {
      throw new AppError('VARIANT_UNAVAILABLE', 'Выбранный товар или тариф недоступен', 404);
    }
    const available = Math.max(0, variant.stock - variant.reserved);
    if (available <= 0) throw new AppError('OUT_OF_STOCK', 'Товар закончился', 409);
    if (quantity > available) {
      throw new AppError('INSUFFICIENT_STOCK', `В наличии только ${available} шт.`, 409, { available });
    }
    return { variant, available };
  }

  addItem(req, variantId, quantity = 1) {
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new AppError('INVALID_QUANTITY', 'Количество должно быть положительным целым числом', 400);
    }
    const cart = this.getCartForRequest(req);
    const existing = this.repo.findItemByVariant(cart.id, Number(variantId));
    const nextQuantity = (existing?.quantity || 0) + qty;
    const { variant, available } = this.assertVariantPurchasable(Number(variantId), nextQuantity);
    if (existing) {
      this.repo.updateItemQuantity(existing.id, nextQuantity);
    } else {
      this.repo.insertItem(cart.id, variant.id, qty);
    }
    this.repo.touch(cart.id);
    return { added: qty, quantity: nextQuantity, available };
  }

  updateItem(req, itemId, quantity) {
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new AppError('INVALID_QUANTITY', 'Количество должно быть положительным целым числом', 400);
    }
    const cart = this.getCartForRequest(req);
    const item = this.repo.getItem(cart.id, Number(itemId));
    if (!item) throw new AppError('CART_ITEM_NOT_FOUND', 'Позиция корзины не найдена', 404);
    this.assertVariantPurchasable(item.variant_id, qty);
    this.repo.updateItemQuantity(item.id, qty);
    this.repo.touch(cart.id);
    return { quantity: qty };
  }

  removeItem(req, itemId) {
    const cart = this.getCartForRequest(req);
    const item = this.repo.getItem(cart.id, Number(itemId));
    if (!item) throw new AppError('CART_ITEM_NOT_FOUND', 'Позиция корзины не найдена', 404);
    this.repo.deleteItem(item.id);
    this.repo.touch(cart.id);
  }

  clear(req) {
    const cart = this.getCartForRequest(req);
    this.repo.deleteAllItems(cart.id);
    this.repo.setPromo(cart.id, null);
    return cart;
  }

  applyPromo(req, code) {
    const cart = this.getCartForRequest(req);
    const view = this.buildView(cart, { userId: req.user?.id || null, email: req.user?.email || '' });
    const result = this.promoService.validate(code, view.subtotal, {
      userId: req.user?.id || null, email: req.user?.email || ''
    });
    if (!result.ok) throw new AppError(result.error || 'PROMO_INVALID', result.message, 400);
    this.repo.setPromo(cart.id, result.code);
    return result;
  }

  removePromo(req) {
    const cart = this.getCartForRequest(req);
    this.repo.setPromo(cart.id, null);
  }

  // Called after login/registration to merge the guest cart into the user's cart.
  mergeGuestCart(sessionId, userId) {
    if (!sessionId || !userId) return;
    const guest = this.repo.findBySession(sessionId);
    if (!guest) return;
    let userCart = this.repo.findByUser(userId);
    if (!userCart) {
      this.db.prepare('UPDATE carts SET user_id = ?, session_id = NULL, updated_at = ? WHERE id = ?')
        .run(userId, new Date().toISOString(), guest.id);
      return;
    }
    const guestItems = this.repo.getItems(guest.id);
    for (const g of guestItems) {
      if (!g.variant_active || !g.product_active) continue;
      const available = Math.max(0, g.stock - g.reserved);
      if (available <= 0) continue;
      const existing = this.repo.findItemByVariant(userCart.id, g.variant_id);
      const nextQty = Math.min(available, (existing?.quantity || 0) + g.quantity);
      if (existing) this.repo.updateItemQuantity(existing.id, nextQty);
      else this.repo.insertItem(userCart.id, g.variant_id, Math.min(available, g.quantity));
    }
    if (!userCart.promo_code && guest.promo_code) {
      this.repo.setPromo(userCart.id, guest.promo_code);
    }
    this.repo.deleteCart(guest.id);
    this.repo.touch(userCart.id);
  }
}
