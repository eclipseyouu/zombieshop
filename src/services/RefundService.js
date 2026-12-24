import { nowIso, withTransaction } from '../database/connection.js';
import { AppError } from '../utils/errors.js';
import { randomBase64Url } from '../utils/crypto.js';
import { sanitizeText } from '../utils/validation.js';

export const REFUND_REASONS = {
  not_activated: 'Код не активируется',
  wrong_item: 'Пришёл не тот товар',
  duplicate_purchase: 'Случайная покупка',
  changed_mind: 'Передумал',
  technical_issue: 'Техническая проблема',
  other: 'Другая причина'
};

export class RefundService {
  constructor({ db, refundRepo, paymentsRepo, ordersRepo, orderService, paymentService, config, logger }) {
    this.db = db;
    this.refundRepo = refundRepo;
    this.paymentsRepo = paymentsRepo;
    this.ordersRepo = ordersRepo;
    this.orderService = orderService;
    this.paymentService = paymentService;
    this.config = config;
    this.logger = logger;
  }

  assertRequestable(order) {
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    if (order.is_test) throw new AppError('REFUND_NOT_ALLOWED', 'Тестовый заказ нельзя вернуть: деньги не списывались', 409);
    if (!['paid', 'fulfilled'].includes(order.status)) {
      if (order.status === 'refund_pending') throw new AppError('REFUND_ALREADY_PENDING', 'Заявка на возврат по этому заказу уже рассматривается', 409);
      if (order.status === 'refunded') throw new AppError('REFUND_ALREADY_DONE', 'Возврат по этому заказу уже выполнен', 409);
      throw new AppError('REFUND_NOT_ALLOWED', 'Возврат доступен только для оплаченных заказов', 409);
    }
    if (this.refundRepo.getPendingForOrder(order.id)) {
      throw new AppError('REFUND_ALREADY_PENDING', 'Заявка на возврат по этому заказу уже рассматривается', 409);
    }
    const payment = this.paymentsRepo.getSucceededForOrder(order.id);
    if (!payment) throw new AppError('REFUND_NO_PAYMENT', 'Не найден успешный платёж для возврата', 409);
    return payment;
  }

  requestRefund({ orderPublicId, req, reasonCode, comment }) {
    const order = this.orderService.getByPublicId(orderPublicId, req);
    this.assertRequestable(order);
    const code = String(reasonCode || '').trim();
    if (!REFUND_REASONS[code]) {
      throw new AppError('INVALID_REASON', 'Выберите причину возврата', 400, { field: 'reasonCode' });
    }
    const cleanComment = sanitizeText(comment, 1000);
    if (code === 'other' && cleanComment.length < 5) {
      throw new AppError('COMMENT_REQUIRED', 'Опишите причину возврата (не менее 5 символов)', 400, { field: 'comment' });
    }
    const request = withTransaction(this.db, () => {
      const created = this.refundRepo.createRequest({
        orderId: order.id,
        userId: req.user?.id || null,
        email: order.email,
        reasonCode: code,
        comment: cleanComment || null
      });
      this.ordersRepo.updateStatus(order.id, 'refund_pending');
      this.ordersRepo.addHistory(order.id, 'refund_pending', `Запрошен возврат: ${REFUND_REASONS[code]}`);
      return created;
    });
    if (this.logger) this.logger.info('refund.requested', { orderId: order.id, requestId: request.id, reasonCode: code });
    return request;
  }

  rejectRequest(requestId, adminId, { adminComment = '' } = {}) {
    const request = this.refundRepo.getRequestById(Number(requestId));
    if (!request) throw new AppError('REFUND_REQUEST_NOT_FOUND', 'Заявка на возврат не найдена', 404);
    if (request.status !== 'pending') throw new AppError('REFUND_REQUEST_RESOLVED', 'Заявка уже обработана', 409);
    const cleanComment = sanitizeText(adminComment, 1000);
    return withTransaction(this.db, () => {
      const updated = this.refundRepo.resolveRequest(request.id, {
        status: 'rejected',
        adminComment: cleanComment || 'Возврат отклонён',
        resolvedBy: adminId
      });
      const restored = this.orderService.restoreStatusAfterRefund(request.order_id);
      this.ordersRepo.addHistory(request.order_id, restored?.status || 'paid', `Возврат отклонён администратором${cleanComment ? `: ${cleanComment}` : ''}`);
      return updated;
    });
  }

  // Approves the pending request and attempts the provider refund. If the provider fails, the request remains pending
  // and the order remains refund_pending, so the admin can retry.
  async approveRequest(requestId, adminId, { adminComment = '', simulateFailure = false } = {}) {
    const request = this.refundRepo.getRequestById(Number(requestId));
    if (!request) throw new AppError('REFUND_REQUEST_NOT_FOUND', 'Заявка на возврат не найдена', 404);
    if (request.status !== 'pending') throw new AppError('REFUND_REQUEST_RESOLVED', 'Заявка уже обработана', 409);
    const order = this.ordersRepo.findById(request.order_id);
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    const payment = this.paymentsRepo.getSucceededForOrder(order.id);
    if (!payment || !payment.provider_payment_id) {
      throw new AppError('REFUND_NO_PAYMENT', 'Не найден успешный платёж для возврата', 409);
    }
    let provider;
    try {
      provider = this.paymentService.getProvider(payment.provider);
    } catch (error) {
      throw error;
    }
    const idempotencyKey = `refund_${order.public_id}_${randomBase64Url(10)}`;
    const reason = REFUND_REASONS[request.reason_code] || 'Возврат средств';
    const refund = this.refundRepo.createRefund({
      refundRequestId: request.id,
      orderId: order.id,
      paymentId: payment.id,
      provider: payment.provider,
      idempotencyKey,
      amount: payment.amount,
      reason,
      createdBy: adminId
    });

    let remote = null;
    let providerError = null;
    try {
      remote = await provider.refundPayment(payment.provider_payment_id, {
        amount: payment.amount,
        idempotencyKey,
        reason,
        simulateFailure: Boolean(simulateFailure)
      });
    } catch (error) {
      providerError = error;
    }

    const remoteStatus = remote ? String(remote.status || '').toLowerCase() : 'failed';
    if (providerError || remoteStatus !== 'succeeded') {
      const errorMessage = providerError?.message || remote?.error_message || remote?.error || 'Платёжный сервис отклонил возврат';
      this.refundRepo.updateRefundStatus(refund.id, 'failed', {
        errorMessage,
        providerRefundId: remote?.id || undefined
      });
      this.ordersRepo.addHistory(order.id, 'refund_pending', `Попытка возврата не удалась: ${errorMessage}`);
      if (this.logger) this.logger.warn('refund.failed', { refundId: refund.id, orderId: order.id, error: errorMessage });
      throw new AppError('REFUND_FAILED', `Возврат не выполнен: ${errorMessage}. Заявка осталась в статусе ожидания, попробуйте ещё раз.`, 502, {
        refundId: refund.id, requestId: request.id
      });
    }

    withTransaction(this.db, () => {
      this.refundRepo.updateRefundStatus(refund.id, 'succeeded', {
        providerRefundId: remote.id || null,
        errorMessage: null
      });
      this.refundRepo.resolveRequest(request.id, {
        status: 'approved',
        adminComment: sanitizeText(adminComment, 1000) || 'Возврат одобрен',
        resolvedBy: adminId
      });
      this.ordersRepo.updateStatus(order.id, 'refunded');
      this.ordersRepo.addHistory(order.id, 'refunded', `Возврат средств выполнен (${(payment.amount / 100).toLocaleString('ru-RU')} ₽)`);
    });
    if (this.logger) this.logger.info('refund.succeeded', { refundId: refund.id, orderId: order.id, amount: payment.amount });
    return {
      request: this.refundRepo.getRequestById(request.id),
      refund: this.refundRepo.getRefundById(refund.id),
      order: this.ordersRepo.findById(order.id)
    };
  }

  listForActor(req) {
    return this.refundRepo.listRequests({}).filter((r) => {
      if (req.user?.role === 'admin') return true;
      if (req.user && r.user_id && r.user_id === req.user.id) return true;
      if (r.user_id === null && req.user) return false;
      return true;
    });
  }

  listRequests(status = '') {
    return this.refundRepo.listRequests({ status });
  }

  listRefunds(status = '') {
    return this.refundRepo.listRefunds({ status });
  }

  listForOrder(orderId) {
    return {
      request: this.refundRepo.getLatestForOrder(orderId),
      refunds: this.refundRepo.listRefundsForOrder(orderId)
    };
  }
}
