import { nowIso, withTransaction } from '../database/connection.js';
import { AppError } from '../utils/errors.js';
import { sanitizeText, isValidEmail } from '../utils/validation.js';
import { randomBase64Url } from '../utils/crypto.js';

const ACTIVE_STATUSES = ['created', 'pending', 'processing'];
const RETRYABLE_STATUSES = ['created', 'pending', 'processing', 'failed', 'cancelled'];
const PAID_STATUSES = ['paid', 'fulfilled', 'refund_pending', 'refunded'];

export class OrderService {
  constructor({ db, orders, carts, promos, inventory, delivery, sessionId = null, config }) {
    this.db = db;
    this.orders = orders;
    this.carts = carts;
    this.promos = promos;
    this.inventory = inventory;
    this.delivery = delivery;
    this.fallbackSessionId = sessionId;
    this.config = config;
    this.paymentService = null;
  }

  setPaymentService(paymentService) {
    this.paymentService = paymentService;
  }

  canAccess(order, req) {
    if (!order) return false;
    if (req?.user?.role === 'admin') return true;
    if (order.user_id !== null && order.user_id !== undefined) {
      return Boolean(req?.user && Number(req.user.id) === Number(order.user_id));
    }
    // Guest order: access is granted by the unguessable public link.
    return true;
  }

  getByPublicId(publicId, req) {
    const order = this.orders.findByPublicId(publicId);
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    if (!this.canAccess(order, req)) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    return order;
  }

  getByIdForAdmin(id) {
    const order = this.orders.findById(Number(id));
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    return order;
  }

  totalUnits(orderId) {
    return this.db.prepare('SELECT COALESCE(SUM(quantity), 0) AS total FROM order_items WHERE order_id = ?').get(orderId).total;
  }

  nextOrderNumber() {
    const year = new Date().getFullYear();
    const prefix = `ZMB-${year}-`;
    const last = this.db.prepare('SELECT order_number FROM orders WHERE order_number LIKE ? ORDER BY order_number DESC LIMIT 1').get(`${prefix}%`);
    let seq = 1;
    if (last?.order_number) {
      const parsed = Number(last.order_number.slice(prefix.length));
      if (Number.isFinite(parsed)) seq = parsed + 1;
    }
    return `${prefix}${String(seq).padStart(5, '0')}`;
  }

  createOrder(req, input = {}) {
    const userId = req.user?.id || null;
    const sessionId = req.sessionId || this.fallbackSessionId || null;
    const rawKey = input.idempotencyKey ? String(input.idempotencyKey).trim().slice(0, 100) : '';

    if (rawKey) {
      const existing = this.orders.findByIdempotencyKey(rawKey);
      if (existing) {
        if (this.canAccess(existing, req)) return { order: existing, reused: true };
        throw new AppError('IDEMPOTENCY_CONFLICT', 'Ключ идемпотентности уже использован', 409);
      }
    }

    const cart = this.carts.getOrCreateCart({ userId, sessionId });
    const actor = { userId, sessionId };
    const email = String(input.email || req.user?.email || '').trim().toLowerCase();
    if (!isValidEmail(email)) throw new AppError('INVALID_EMAIL', 'Укажите корректный email для получения заказа', 400, { field: 'email' });
    let customerName = sanitizeText(input.customerName || req.user?.name || '', 80);
    if (customerName && customerName.length < 2) throw new AppError('INVALID_NAME', 'Укажите имя получателя', 400, { field: 'customerName' });
    if (!customerName) customerName = 'Покупатель';

    const view = this.carts.buildView(cart, { userId, email });
    if (!view.items.length || view.rawCount <= 0) throw new AppError('CART_EMPTY', 'Корзина пуста', 400);
    if (view.hasBlockingIssues || view.items.some((item) => !item.isAvailable || item.stockExceeded)) {
      const message = view.issues[0] || 'Некоторые товары недоступны в выбранном количестве. Обновите корзину.';
      throw new AppError('CART_STOCK_ISSUES', message, 409, { issues: view.issues });
    }

    const isTest = Boolean(input.testPayment);
    if (isTest && !this.config.testPayment?.enabled) {
      throw new AppError('TEST_PAYMENT_DISABLED', 'Тестовая оплата отключена', 403);
    }

    let promoResult = null;
    if (!isTest && cart.promo_code) {
      promoResult = this.promos.validate(cart.promo_code, view.subtotal, { userId, email });
      if (!promoResult.ok) {
        throw new AppError(promoResult.error || 'PROMO_INVALID', promoResult.message, 409, { promoCode: cart.promo_code });
      }
    }

    let discount;
    let total;
    if (isTest) {
      const testAmount = Number(this.config.testPayment?.amount);
      if (!Number.isInteger(testAmount) || testAmount <= 0) {
        throw new AppError('TEST_PAYMENT_INVALID_AMOUNT', 'Некорректная сумма тестовой оплаты', 500);
      }
      total = Math.min(testAmount, view.subtotal);
      discount = view.subtotal - total;
    } else {
      discount = promoResult ? promoResult.discount : 0;
      total = Math.max(0, view.subtotal - discount);
    }
    if (total <= 0) throw new AppError('INVALID_TOTAL', 'Сумма заказа должна быть больше нуля', 400);

    const now = new Date();
    const reserveExpiresAt = new Date(now.getTime() + this.config.orderReservationMinutes * 60 * 1000).toISOString();

    const order = withTransaction(this.db, () => {
      let orderNumber = this.nextOrderNumber();
      const publicId = randomBase64Url(18);
      let created;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          created = this.orders.create({
            publicId: attempt === 0 ? publicId : randomBase64Url(18),
            orderNumber,
            userId,
            sessionId,
            email,
            customerName,
            status: 'created',
            subtotal: view.subtotal,
            discount,
            total,
            promoCode: promoResult ? promoResult.code : null,
            paymentProvider: this.config.paymentProvider || 'zombiepay',
            isTest,
            idempotencyKey: rawKey || `ord_${randomBase64Url(18)}`,
            reserveExpiresAt
          });
          break;
        } catch (error) {
          if (!String(error.message).includes('order_number') && !String(error.message).includes('UNIQUE')) throw error;
          orderNumber = this.nextOrderNumber();
        }
      }
      if (!created) throw new AppError('ORDER_CREATE_FAILED', 'Не удалось создать заказ, попробуйте ещё раз', 500);

      for (const item of view.items) {
        this.orders.insertItem({
          orderId: created.id,
          productId: item.productId,
          variantId: item.variantId,
          productName: item.productName,
          productSlug: item.productSlug,
          variantTitle: item.variantTitle,
          unitPrice: item.price,
          quantity: item.billableQuantity,
          lineTotal: item.price * item.billableQuantity
        });
      }

      const reserveItems = view.items
        .filter((item) => item.billableQuantity > 0)
        .map((item) => ({ variantId: item.variantId, quantity: item.billableQuantity, productName: item.productName, variantTitle: item.variantTitle }));
      this.inventory.reserveForOrder(created.id, reserveItems, reserveExpiresAt, { skipInventoryKeys: isTest });

      if (promoResult) {
        this.promos.repo.createUsage({
          promoId: promoResult.promo.id,
          orderId: created.id,
          userId,
          email,
          discountAmount: discount
        });
      }

      this.orders.addHistory(created.id, 'created', 'Заказ создан, товар зарезервирован');

      if (isTest) {
        const paidAt = nowIso();
        const providerPaymentId = `test_${created.public_id}`;
        this.db.prepare(`
          INSERT INTO payments (order_id, provider, provider_payment_id, idempotency_key, amount, currency, status,
            confirmation_url, is_exceptional, created_at, updated_at, paid_at)
          VALUES (?, 'test', ?, ?, ?, 'RUB', 'succeeded', NULL, 0, ?, ?, ?)
        `).run(created.id, providerPaymentId, providerPaymentId, total, paidAt, paidAt, paidAt);
        this.markPaid(created.id, { paidAt });
      }

      this.carts.repo.deleteAllItems(cart.id);
      this.carts.repo.setPromo(cart.id, null);

      return this.orders.findById(created.id);
    });

    return { order, reused: false };
  }

  itemsWithDeliveries(order) {
    const items = this.orders.getItems(order.id);
    const deliveries = this.delivery.listByOrder(order.id);
    const paid = PAID_STATUSES.includes(order.status);
    const byItem = new Map();
    for (const d of deliveries) {
      if (!byItem.has(d.order_item_id)) byItem.set(d.order_item_id, []);
      byItem.get(d.order_item_id).push(d);
    }
    return items.map((item) => ({
      ...item,
      deliveries: paid ? (byItem.get(item.id) || []) : [],
      deliveredCount: byItem.get(item.id)?.length || 0
    }));
  }

  getView(order) {
    const items = this.itemsWithDeliveries(order);
    const paymentsList = this.paymentService ? this.paymentService.paymentsRepo.listByOrder(order.id) : [];
    const payment = paymentsList[0] || null;
    const history = this.orders.getHistory(order.id);
    const refundRequest = this.paymentService ? this.paymentService.refundRepo.getLatestForOrder(order.id) : null;
    const refunds = this.paymentService ? this.paymentService.refundRepo.listRefundsForOrder(order.id) : [];
    const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
    const deliveredCount = items.reduce((sum, item) => sum + item.deliveredCount, 0);
    const pendingRefund = refundRequest && refundRequest.status === 'pending';
    return {
      order,
      items,
      payments: paymentsList,
      payment,
      history,
      refundRequest,
      refunds,
      totalQuantity,
      deliveredCount,
      canPay: RETRYABLE_STATUSES.includes(order.status),
      canCancel: ACTIVE_STATUSES.includes(order.status),
      canRefund: !order.is_test && ['paid', 'fulfilled'].includes(order.status) && deliveredCount > 0 && !pendingRefund,
      pendingRefund: Boolean(pendingRefund)
    };
  }

  getViewByPublicId(publicId, req) {
    const order = this.getByPublicId(publicId, req);
    return this.getView(order);
  }

  // Grants a fresh reservation window + stock reservation when retrying payment for a failed/cancelled order.
  prepareRetry(orderId) {
    const order = this.orders.findById(orderId);
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    if (!RETRYABLE_STATUSES.includes(order.status)) {
      throw new AppError('ORDER_NOT_PAYABLE', 'Этот заказ нельзя оплатить повторно', 409);
    }
    const existingReservations = this.inventory.getActiveReservations(order.id);
    if (existingReservations.length === 0) {
      const items = this.orders.getItems(order.id).map((item) => ({
        variantId: item.variant_id, quantity: item.quantity, productName: item.product_name, variantTitle: item.variant_title
      }));
      const expiresAt = new Date(Date.now() + this.config.orderReservationMinutes * 60 * 1000).toISOString();
      withTransaction(this.db, () => {
        this.inventory.reserveForOrder(order.id, items, expiresAt);
        this.orders.setReserveExpiry(order.id, expiresAt);
        const usage = this.promos.repo.getUsageByOrder(order.id);
        if (usage && usage.status === 'released') {
          this.promos.repo.setUsageStatus(order.id, 'reserved');
        }
      });
    }
    return this.orders.findById(order.id);
  }

  // Releases everything held for an unpaid order and moves it to a terminal status. Idempotent.
  cancelOrder(orderId, { status = 'cancelled', comment = null, byAdmin = false } = {}) {
    return withTransaction(this.db, () => {
      const order = this.orders.findById(orderId);
      if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
      if (!ACTIVE_STATUSES.includes(order.status)) {
        return { order, changed: false };
      }
      this.inventory.releaseOrderReservations(order.id);
      this.promos.releaseUsage(order.id);
      const now = nowIso();
      this.orders.updateStatus(order.id, status, status === 'cancelled' ? { cancelledAt: now } : {});
      if (this.paymentService) {
        this.paymentService.paymentsRepo.db.prepare(`
          UPDATE payments SET status = ?, error_code = COALESCE(error_code, ?), error_message = COALESCE(error_message, ?), updated_at = ?
          WHERE order_id = ? AND status IN ('created', 'pending', 'processing')
        `).run(status === 'expired' ? 'expired' : 'cancelled', status === 'expired' ? 'ORDER_EXPIRED' : 'ORDER_CANCELLED',
          status === 'expired' ? 'Время на оплату истекло' : 'Заказ отменён', now, order.id);
      }
      const defaultComment = status === 'expired' ? 'Время на оплату истекло, резерв снят' : (byAdmin ? 'Заказ отменён администратором' : 'Заказ отменён покупателем');
      this.orders.addHistory(order.id, status, comment || defaultComment);
      return { order: this.orders.findById(order.id), changed: true };
    });
  }

  async expireOverdueOrders(now = nowIso()) {
    const overdue = this.orders.listOverdue(now);
    const expired = [];
    for (const order of overdue) {
      if (this.paymentService) {
        try {
          await this.paymentService.expireRemotePaymentForOrder(order.id);
        } catch {
          // Remote expiration is best-effort; the order is expired locally regardless.
        }
      }
      const result = this.cancelOrder(order.id, { status: 'expired' });
      if (result.changed) expired.push(result.order);
    }
    return expired;
  }

  // Called inside the payment success transaction (PaymentService). Idempotent.
  markPaid(orderId, { paidAt = nowIso() } = {}) {
    const order = this.orders.findById(orderId);
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    if (order.status === 'refunded') return { order, statusChanged: false };
    if (!PAID_STATUSES.includes(order.status)) {
      this.orders.updateStatus(order.id, 'paid', { paidAt: order.paid_at || paidAt });
      this.orders.addHistory(order.id, 'paid', 'Оплата подтверждена');
    }
    this.promos.markUsageUsed(order.id);
    const fulfillment = this.fulfillPaidOrder(order.id);
    return { order: this.orders.findById(order.id), fulfillment, statusChanged: true };
  }

  // Delivers keys for a paid order (or finishes a partially delivered one). Must be called inside a transaction.
  fulfillPaidOrder(orderId) {
    const order = this.orders.findById(orderId);
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    if (!PAID_STATUSES.includes(order.status)) {
      throw new AppError('ORDER_NOT_PAID', 'Заказ ещё не оплачен', 409);
    }
    const result = this.delivery.fulfillOrder(order.id);
    const total = this.totalUnits(order.id);
    const delivered = this.db.prepare('SELECT COUNT(*) AS count FROM deliveries WHERE order_id = ?').get(order.id).count;
    if (delivered >= total) {
      if (order.status === 'paid') {
        this.orders.updateStatus(order.id, 'fulfilled', { fulfilledAt: nowIso() });
        this.orders.addHistory(order.id, 'fulfilled', 'Все цифровые коды выданы');
      }
      return { delivered, total, shortage: false, complete: true };
    }
    this.orders.addHistory(order.id, 'paid', `Оплачено, ожидает выдачи: выдано ${delivered} из ${total} позиций`);
    return { delivered, total, shortage: true, complete: false };
  }

  markFailed(orderId, { reason = 'Платёж отклонён', errorCode = null } = {}) {
    return withTransaction(this.db, () => {
      const order = this.orders.findById(orderId);
      if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
      if (!ACTIVE_STATUSES.includes(order.status)) return { order, changed: false };
      this.inventory.releaseOrderReservations(order.id);
      this.promos.releaseUsage(order.id);
      this.orders.updateStatus(order.id, 'failed');
      this.orders.addHistory(order.id, 'failed', errorCode ? `${reason} (${errorCode})` : reason);
      return { order: this.orders.findById(order.id), changed: true };
    });
  }

  restoreStatusAfterRefund(orderId) {
    const order = this.orders.findById(orderId);
    if (!order) return null;
    const total = this.totalUnits(orderId);
    const delivered = this.db.prepare('SELECT COUNT(*) AS count FROM deliveries WHERE order_id = ?').get(orderId).count;
    const status = delivered >= total ? 'fulfilled' : 'paid';
    this.orders.updateStatus(orderId, status);
    return this.orders.findById(orderId);
  }

  listForUser(userId) {
    return this.orders.listByUser(userId);
  }

  claimGuestOrders(sessionId, userId) {
    if (!sessionId || !userId) return 0;
    const info = this.db.prepare('UPDATE orders SET user_id = ?, updated_at = ? WHERE session_id = ? AND user_id IS NULL')
      .run(userId, nowIso(), sessionId);
    this.db.prepare(`
      UPDATE refund_requests SET user_id = ?
      WHERE user_id IS NULL AND order_id IN (SELECT id FROM orders WHERE session_id = ? AND user_id = ?)
    `).run(userId, sessionId, userId);
    return Number(info.changes);
  }

  listForGuest(sessionId) {
    if (!sessionId) return [];
    return this.orders.listBySession(sessionId);
  }

  maskEmail(email) {
    const [name, domain] = String(email || '').split('@');
    if (!domain) return email || '';
    return `${name.slice(0, 2)}***@${domain}`;
  }
}
