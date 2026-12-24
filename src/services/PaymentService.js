import { nowIso, withTransaction } from '../database/connection.js';
import { AppError } from '../utils/errors.js';
import { randomBase64Url, hmacSha256Hex, safeEqual } from '../utils/crypto.js';

const RETRYABLE_ORDER_STATUSES = ['created', 'pending', 'processing', 'failed', 'cancelled'];
const ACTIVE_ORDER_STATUSES = ['created', 'pending', 'processing'];
const PAID_ORDER_STATUSES = ['paid', 'fulfilled', 'refund_pending', 'refunded'];

export class PaymentService {
  constructor({ db, paymentsRepo, ordersRepo, webhookRepo, refundRepo, orderService, providers, config, logger }) {
    this.db = db;
    this.paymentsRepo = paymentsRepo;
    this.ordersRepo = ordersRepo;
    this.webhookRepo = webhookRepo;
    this.refundRepo = refundRepo;
    this.orderService = orderService;
    this.providers = providers;
    this.config = config;
    this.logger = logger;
  }

  getProvider(name) {
    const key = name || this.config.paymentProvider;
    const provider = this.providers[key];
    if (!provider) throw new AppError('PAYMENT_PROVIDER_UNKNOWN', `Платёжный провайдер «${key}» не поддерживается`, 400);
    return provider;
  }

  normalizeProviderStatus(status) {
    const value = String(status || '').toLowerCase();
    if (['succeeded', 'success', 'paid'].includes(value)) return 'succeeded';
    if (['failed', 'declined', 'error'].includes(value)) return 'failed';
    if (['cancelled', 'canceled'].includes(value)) return 'cancelled';
    if (['expired'].includes(value)) return 'expired';
    if (['processing', 'waiting_for_capture'].includes(value)) return 'processing';
    return 'pending';
  }

  verifySignature(rawBody, headers = {}) {
    const secret = this.config.zombiePay.webhookSecret;
    const headerSig = String(headers['x-zombiepay-signature'] || '');
    const headerTs = String(headers['x-zombiepay-timestamp'] || '');
    if (!secret) return { valid: false, reason: 'webhook_secret_not_configured' };
    if (!headerSig || !headerTs) return { valid: false, reason: 'missing_signature_headers' };
    let timestampMs;
    if (/^\d+$/.test(headerTs)) {
      const numeric = Number(headerTs);
      timestampMs = numeric > 1e12 ? numeric : numeric * 1000;
    } else {
      timestampMs = Date.parse(headerTs);
    }
    if (!Number.isFinite(timestampMs)) return { valid: false, reason: 'invalid_timestamp' };
    const ageSeconds = Math.abs(Date.now() - timestampMs) / 1000;
    if (ageSeconds > this.config.webhookToleranceSeconds) {
      return { valid: false, reason: 'timestamp_out_of_range' };
    }
    const expected = hmacSha256Hex(secret, `${headerTs}.${rawBody}`);
    const provided = headerSig.replace(/^(sha256=|v1=)/i, '').trim().toLowerCase();
    if (!safeEqual(expected, provided)) return { valid: false, reason: 'signature_mismatch' };
    return { valid: true, reason: null };
  }

  // ---------- Creating / resuming payments ----------

  async payOrder(orderInput, { providerName } = {}) {
    let order = this.ordersRepo.findById(orderInput.id);
    if (!order) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);
    if (!RETRYABLE_ORDER_STATUSES.includes(order.status)) {
      throw new AppError('ORDER_NOT_PAYABLE', 'Заказ уже оплачен или больше не может быть оплачен', 409);
    }
    const provider = this.getProvider(providerName || order.payment_provider || this.config.paymentProvider);

    const latest = this.paymentsRepo.getLatestForOrder(order.id);
    if (latest && ['pending', 'processing'].includes(latest.status) && latest.confirmation_url && latest.provider_payment_id) {
      return { payment: latest, order, confirmationUrl: latest.confirmation_url, resumed: true };
    }

    const wasRetryableTerminal = ['failed', 'cancelled'].includes(order.status);
    if (wasRetryableTerminal) {
      order = this.orderService.prepareRetry(order.id);
    }

    const idempotencyKey = `pay_${order.public_id}_${randomBase64Url(12)}`;
    const payment = this.paymentsRepo.create({
      orderId: order.id,
      provider: provider.name,
      idempotencyKey,
      amount: order.total,
      currency: order.currency || 'RUB',
      status: 'created'
    });

    const returnUrl = this.buildReturnUrl(order);
    let gatewayResponse;
    try {
      gatewayResponse = await provider.createPayment({ order, idempotencyKey, returnUrl });
    } catch (error) {
      withTransaction(this.db, () => {
        this.paymentsRepo.updateStatus(payment.id, 'failed', {
          errorCode: error.code || 'PAYMENT_PROVIDER_ERROR',
          errorMessage: error.message || 'Ошибка платёжного сервиса'
        });
        if (wasRetryableTerminal) {
          // The retry re-reserved stock; give it back so abandoned retries don't hold inventory.
          this.orderService.inventory.releaseOrderReservations(order.id);
          this.orderService.promos.releaseUsage(order.id);
          this.ordersRepo.addHistory(order.id, 'failed', `Не удалось создать повторный платёж: ${error.message}`);
        }
      });
      if (this.logger) this.logger.warn('payment.create_failed', { orderId: order.id, paymentId: payment.id, error: error.message });
      throw new AppError(
        error.code === 'PAYMENT_PROVIDER_NOT_CONFIGURED' ? error.code : 'PAYMENT_PROVIDER_UNAVAILABLE',
        error.code === 'PAYMENT_PROVIDER_NOT_CONFIGURED'
          ? error.message
          : 'Не удалось связаться с платёжным сервисом. Заказ сохранён — попробуйте повторить оплату.',
        error.code === 'PAYMENT_PROVIDER_NOT_CONFIGURED' ? 503 : 502
      );
    }

    const gatewayStatus = this.normalizeProviderStatus(gatewayResponse.status);
    let updatedPayment;
    let updatedOrder;
    let outcome;

    try {
      withTransaction(this.db, () => {
        this.paymentsRepo.updateStatus(payment.id, gatewayStatus === 'succeeded' ? 'pending' : gatewayStatus, {
          providerPaymentId: gatewayResponse.id || null,
          confirmationUrl: gatewayResponse.confirmation_url || null,
          errorCode: gatewayResponse.error_code || null,
          errorMessage: gatewayResponse.error_message || null
        });
        updatedPayment = this.paymentsRepo.findById(payment.id);
        updatedOrder = this.ordersRepo.findById(order.id);

        if (gatewayStatus === 'succeeded') {
          updatedPayment = this.paymentsRepo.markPaid(payment.id, gatewayResponse.id || null);
          this.orderService.markPaid(order.id, { paidAt: nowIso() });
          outcome = 'succeeded';
        } else if (['failed', 'cancelled', 'expired'].includes(gatewayStatus)) {
          this.paymentsRepo.updateStatus(payment.id, gatewayStatus, {
            errorCode: gatewayResponse.error_code || 'PAYMENT_FAILED',
            errorMessage: gatewayResponse.error_message || 'Платёж отклонён'
          });
          if (gatewayStatus === 'failed') {
            this.orderService.markFailed(order.id, { reason: 'Платёж отклонён', errorCode: gatewayResponse.error_code || null });
          } else {
            this.orderService.cancelOrder(order.id, {
              status: gatewayStatus === 'expired' ? 'expired' : 'cancelled',
              comment: gatewayResponse.error_message || 'Платёж не завершён'
            });
          }
          outcome = gatewayStatus;
        } else {
          // pending / processing
          if (ACTIVE_ORDER_STATUSES.includes(updatedOrder.status) || ['failed', 'cancelled'].includes(updatedOrder.status)) {
            this.ordersRepo.updateStatus(order.id, gatewayStatus, { paymentMethod: updatedOrder.payment_method || null });
            this.ordersRepo.addHistory(
              order.id,
              gatewayStatus,
              wasRetryableTerminal
                ? `Повторная попытка оплаты: платёж ${gatewayResponse.id} создан`
                : `Платёж ${gatewayResponse.id} создан, ожидается оплата`
            );
          }
          outcome = gatewayStatus;
        }
        updatedPayment = this.paymentsRepo.findById(payment.id);
        updatedOrder = this.ordersRepo.findById(order.id);
      });
    } catch (error) {
      if (this.logger) this.logger.error('payment.persist_failed', { orderId: order.id, paymentId: payment.id, error: error.message });
      throw error;
    }

    if (this.logger) {
      this.logger.info('payment.created', {
        orderId: order.id, paymentId: payment.id, providerPaymentId: gatewayResponse.id, status: outcome
      });
    }
    return {
      payment: updatedPayment,
      order: updatedOrder,
      confirmationUrl: updatedPayment.confirmation_url,
      resumed: false
    };
  }

  async cancelPendingOrder(order, { comment = 'Заказ отменён покупателем' } = {}) {
    if (!ACTIVE_ORDER_STATUSES.includes(order.status)) {
      throw new AppError('ORDER_NOT_CANCELLABLE', 'Этот заказ уже нельзя отменить', 409);
    }
    const latest = this.paymentsRepo.getLatestForOrder(order.id);
    if (latest && ['pending', 'processing'].includes(latest.status) && latest.provider_payment_id) {
      try {
        const provider = this.getProvider(latest.provider);
        await provider.cancelPayment(latest.provider_payment_id);
      } catch (error) {
        if (this.logger) this.logger.warn('payment.remote_cancel_failed', { orderId: order.id, error: error.message });
      }
    }
    const result = this.orderService.cancelOrder(order.id, { status: 'cancelled', comment });
    return result.order;
  }

  async expireRemotePaymentForOrder(orderId) {
    const latest = this.paymentsRepo.getLatestForOrder(orderId);
    if (!latest || !['pending', 'processing'].includes(latest.status) || !latest.provider_payment_id) return;
    try {
      const provider = this.getProvider(latest.provider);
      await provider.cancelPayment(latest.provider_payment_id);
    } catch (error) {
      if (this.logger) this.logger.warn('payment.remote_expire_failed', { orderId, error: error.message });
    }
  }

  // ---------- Applying provider results (webhook + return sync) ----------

  verifyRemoteAgainstLocal(order, payment, remote) {
    if (remote.order_number && order.order_number && remote.order_number !== order.order_number) {
      throw new AppError('PAYMENT_MISMATCH', 'Номер заказа в платеже не совпадает с заказом', 400);
    }
    if (remote.amount !== undefined && remote.amount !== null && Number(remote.amount) !== Number(payment.amount)) {
      throw new AppError('PAYMENT_AMOUNT_MISMATCH', 'Сумма платежа не совпадает с суммой заказа', 400);
    }
    if (remote.currency && String(remote.currency).toUpperCase() !== String(order.currency || 'RUB').toUpperCase()) {
      throw new AppError('PAYMENT_CURRENCY_MISMATCH', 'Валюта платежа не совпадает с валютой заказа', 400);
    }
  }

  // Applies an authoritative provider payment state to local payment + order. Must be called inside a transaction.
  applyRemotePayment(payment, order, remote) {
    const remoteStatus = this.normalizeProviderStatus(remote.status);
    const paidAt = remote.paid_at || remote.captured_at || nowIso();

    if (remoteStatus === 'succeeded') {
      if (payment.status === 'succeeded') {
        if (!PAID_ORDER_STATUSES.includes(order.status)) {
          this.orderService.markPaid(order.id, { paidAt });
        }
        return { result: 'already_processed', orderStatus: this.ordersRepo.findById(order.id).status };
      }
      this.paymentsRepo.markPaid(payment.id, remote.id || payment.provider_payment_id);
      const paid = this.orderService.markPaid(order.id, { paidAt });
      return {
        result: 'processed',
        orderStatus: paid.order.status,
        fulfillment: paid.fulfillment,
        latePayment: ['expired', 'cancelled', 'failed'].includes(order.status)
      };
    }

    if (['failed', 'cancelled', 'expired'].includes(remoteStatus)) {
      if (payment.status === 'succeeded') {
        return { result: 'ignored', reason: 'payment_already_succeeded', orderStatus: order.status };
      }
      const errorCode = remote.error_code || (remoteStatus === 'failed' ? 'PAYMENT_FAILED' : `PAYMENT_${remoteStatus.toUpperCase()}`);
      const errorMessage = remote.error_message || (
        remoteStatus === 'failed' ? 'Платёж отклонён' : remoteStatus === 'cancelled' ? 'Платёж отменён' : 'Срок оплаты истёк'
      );
      this.paymentsRepo.updateStatus(payment.id, remoteStatus, { errorCode, errorMessage });
      if (ACTIVE_ORDER_STATUSES.includes(order.status)) {
        if (remoteStatus === 'failed') {
          this.orderService.markFailed(order.id, { reason: 'Платёж отклонён', errorCode });
        } else {
          this.orderService.cancelOrder(order.id, {
            status: remoteStatus === 'expired' ? 'expired' : 'cancelled',
            comment: errorMessage
          });
        }
      }
      return { result: 'processed', orderStatus: this.ordersRepo.findById(order.id).status };
    }

    // pending / processing
    if (payment.status === 'succeeded') {
      return { result: 'ignored', reason: 'payment_already_succeeded', orderStatus: order.status };
    }
    this.paymentsRepo.updateStatus(payment.id, remoteStatus, {
      providerPaymentId: remote.id || payment.provider_payment_id,
      errorCode: remote.error_code || null,
      errorMessage: remote.error_message || null
    });
    if (order.status === 'created' && ['pending', 'processing'].includes(remoteStatus)) {
      this.ordersRepo.updateStatus(order.id, remoteStatus);
      this.ordersRepo.addHistory(order.id, remoteStatus, remoteStatus === 'processing' ? 'Платёж обрабатывается' : 'Ожидается оплата');
    }
    return { result: 'processed', orderStatus: this.ordersRepo.findById(order.id).status };
  }

  buildReturnUrl(order) {
    const rawUrl = this.config.yookassa?.returnUrl || `${this.config.appUrl}/payment/return`;
    try {
      const url = new URL(rawUrl);
      url.searchParams.set('order', order.public_id);
      return url.toString();
    } catch {
      return `${this.config.appUrl}/payment/return?order=${encodeURIComponent(order.public_id)}`;
    }
  }

  async handleYooKassaNotification({ rawBody, headers = {} }) {
    const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
    let payload = null;
    try { payload = JSON.parse(bodyText); } catch { payload = null; }

    const event = payload?.event ? String(payload.event) : null;
    const object = payload?.object && typeof payload.object === 'object' ? payload.object : null;
    const providerPaymentId = object?.id ? String(object.id) : null;
    const orderNumber = object?.metadata?.order_number ? String(object.metadata.order_number) : null;
    const eventId = (headers['x-yookassa-event-id'] ? String(headers['x-yookassa-event-id']) : null)
      || (event && providerPaymentId ? `yookassa:${event}:${providerPaymentId}` : null);
    const logBase = {
      eventId, type: event, paymentId: providerPaymentId, orderNumber, provider: 'yookassa',
      payload: bodyText.slice(0, 50000), attempts: 1
    };

    if (!payload || !event || !providerPaymentId) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: false, result: 'invalid_payload', error: 'Не хватает event или object.id' });
      return { statusCode: 400, body: { received: false, status: 'invalid_payload' } };
    }

    if (!event.startsWith('payment.')) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: false, result: 'ignored', error: `Неизвестный тип события: ${event}`, processedAt: nowIso() });
      return { statusCode: 200, body: { received: true, status: 'ignored' } };
    }

    let remote;
    try {
      const provider = this.getProvider('yookassa');
      remote = await provider.getPayment(providerPaymentId);
    } catch (error) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: false, result: 'error', error: `Не удалось проверить платёж через API: ${error.message}` });
      if (this.logger) this.logger.error('yookassa.webhook_verify_failed', { eventId, error: error.message });
      return { statusCode: 502, body: { received: false, status: 'verification_failed' } };
    }

    try {
      const outcome = withTransaction(this.db, () => {
        if (this.webhookRepo.isEventProcessed(eventId)) {
          return { result: 'duplicate' };
        }
        const payment = this.paymentsRepo.findByProviderPaymentId('yookassa', providerPaymentId)
          || (orderNumber ? this.findPaymentByOrderNumber('yookassa', orderNumber, providerPaymentId) : null);
        if (!payment) {
          this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'ignored', error: 'Платёж не найден в базе магазина', processedAt: nowIso() });
          this.webhookRepo.markEventProcessed(eventId, event);
          return { result: 'ignored', reason: 'payment_not_found' };
        }
        const order = this.ordersRepo.findById(payment.order_id);
        if (!order) {
          this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'ignored', error: 'Заказ не найден', processedAt: nowIso() });
          this.webhookRepo.markEventProcessed(eventId, event);
          return { result: 'ignored', reason: 'order_not_found' };
        }
        if (!payment.provider_payment_id) {
          this.paymentsRepo.setProviderPaymentId(payment.id, providerPaymentId);
          payment = this.paymentsRepo.findById(payment.id);
        }
        this.verifyRemoteAgainstLocal(order, payment, remote);
        const result = this.applyRemotePayment(payment, order, remote);
        this.webhookRepo.markEventProcessed(eventId, event);
        return result;
      });

      this.webhookRepo.logEvent({
        ...logBase, signatureValid: true,
        result: outcome.result,
        error: outcome.reason || null,
        processedAt: nowIso()
      });
      if (this.logger) {
        this.logger.info('yookassa.webhook_processed', { eventId, event, paymentId: providerPaymentId, result: outcome.result, orderStatus: outcome.orderStatus });
      }
      return {
        statusCode: 200,
        body: {
          received: true,
          status: outcome.result,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
          ...(outcome.orderStatus ? { order_status: outcome.orderStatus } : {})
        }
      };
    } catch (error) {
      const isAppError = error instanceof AppError;
      this.webhookRepo.logEvent({
        ...logBase, signatureValid: true,
        result: isAppError ? 'rejected' : 'error',
        error: error.message
      });
      if (this.logger) this.logger.error('yookassa.webhook_failed', { eventId: event, error: error.message });
      return {
        statusCode: isAppError ? 400 : 500,
        body: { received: false, status: isAppError ? 'rejected' : 'error', message: error.message }
      };
    }
  }

  async handleWebhook({ rawBody, headers = {}, providerName = 'zombiepay' }) {
    const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
    let payload = null;
    try { payload = JSON.parse(bodyText); } catch { payload = null; }

    const headerEventId = headers['x-zombiepay-event-id'] ? String(headers['x-zombiepay-event-id']) : null;
    const eventId = headerEventId || (payload?.id ? String(payload.id) : null);
    const type = payload?.type ? String(payload.type) : null;
    const dataPayment = payload?.data?.payment || payload?.payment || null;
    const providerPaymentId = dataPayment?.id ? String(dataPayment.id) : null;
    const orderNumber = dataPayment?.order_number ? String(dataPayment.order_number) : null;
    const attempts = Number.parseInt(headers['x-zombiepay-attempt'] || payload?.attempt || '1', 10) || 1;
    const logBase = {
      eventId, type, paymentId: providerPaymentId, orderNumber, provider: providerName,
      payload: bodyText.slice(0, 50000), attempts
    };

    const signature = this.verifySignature(bodyText, headers);
    if (!signature.valid) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: false, result: 'invalid_signature', error: signature.reason });
      if (this.logger) this.logger.warn('webhook.invalid_signature', { eventId, reason: signature.reason });
      return { statusCode: 401, body: { received: false, status: 'invalid_signature' } };
    }

    if (eventId && this.webhookRepo.isEventProcessed(eventId)) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'duplicate' });
      return { statusCode: 200, body: { received: true, status: 'duplicate' } };
    }

    if (!payload || !type || !providerPaymentId) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'invalid_payload', error: 'Не хватает type или data.payment.id' });
      return { statusCode: 400, body: { received: false, status: 'invalid_payload' } };
    }

    if (!type.startsWith('payment.')) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'ignored', error: `Неизвестный тип события: ${type}`, processedAt: nowIso() });
      if (eventId) this.webhookRepo.markEventProcessed(eventId, type);
      return { statusCode: 200, body: { received: true, status: 'ignored' } };
    }

    let remote;
    try {
      const provider = this.getProvider(providerName);
      remote = await provider.getPayment(providerPaymentId);
    } catch (error) {
      this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'error', error: `Не удалось проверить платёж через API: ${error.message}` });
      if (this.logger) this.logger.error('webhook.verify_failed', { eventId, error: error.message });
      return { statusCode: 502, body: { received: false, status: 'verification_failed' } };
    }

    try {
      const outcome = withTransaction(this.db, () => {
        if (eventId && this.webhookRepo.isEventProcessed(eventId)) {
          return { duplicate: true, result: 'duplicate' };
        }
        const payment = this.paymentsRepo.findByProviderPaymentId(providerName, providerPaymentId)
          || (orderNumber ? this.findPaymentByOrderNumber(providerName, orderNumber, providerPaymentId) : null);
        if (!payment) {
          // Unknown payment for this shop: acknowledge so the gateway stops retrying.
          this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'ignored', error: 'Платёж не найден в базе магазина', processedAt: nowIso() });
          if (eventId) this.webhookRepo.markEventProcessed(eventId, type);
          return { result: 'ignored', reason: 'payment_not_found' };
        }
        const order = this.ordersRepo.findById(payment.order_id);
        if (!order) {
          this.webhookRepo.logEvent({ ...logBase, signatureValid: true, result: 'ignored', error: 'Заказ не найден', processedAt: nowIso() });
          if (eventId) this.webhookRepo.markEventProcessed(eventId, type);
          return { result: 'ignored', reason: 'order_not_found' };
        }
        if (!payment.provider_payment_id) {
          this.paymentsRepo.setProviderPaymentId(payment.id, providerPaymentId);
          payment = this.paymentsRepo.findById(payment.id);
        }
        this.verifyRemoteAgainstLocal(order, payment, remote);
        // Ensure the provider payment points to the same order number when the provider exposes it.
        let result;
        try {
          result = this.applyRemotePayment(payment, order, remote);
        } catch (error) {
          if (error instanceof AppError) throw error;
          throw error;
        }
        if (eventId) this.webhookRepo.markEventProcessed(eventId, type);
        return result;
      });

      const processedAt = nowIso();
      this.webhookRepo.logEvent({
        ...logBase, signatureValid: true,
        result: outcome.duplicate ? 'duplicate' : outcome.result,
        error: outcome.reason || null, processedAt
      });
      if (this.logger) {
        this.logger.info('webhook.processed', { eventId, type, paymentId: providerPaymentId, result: outcome.result, orderStatus: outcome.orderStatus });
      }
      return {
        statusCode: 200,
        body: {
          received: true,
          status: outcome.duplicate ? 'duplicate' : outcome.result,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
          ...(outcome.orderStatus ? { order_status: outcome.orderStatus } : {})
        }
      };
    } catch (error) {
      const isAppError = error instanceof AppError;
      this.webhookRepo.logEvent({
        ...logBase, signatureValid: true,
        result: isAppError ? 'rejected' : 'error',
        error: error.message
      });
      if (this.logger) this.logger.error('webhook.processing_failed', { eventId, error: error.message });
      return {
        statusCode: isAppError ? 400 : 500,
        body: { received: false, status: isAppError ? 'rejected' : 'error', message: error.message }
      };
    }
  }

  findPaymentByOrderNumber(providerName, orderNumber, providerPaymentId) {
    const order = this.ordersRepo.findByOrderNumber(orderNumber);
    if (!order) return null;
    const payments = this.paymentsRepo.listByOrder(order.id).filter((p) => p.provider === providerName);
    if (!payments.length) return null;
    return payments.find((p) => !p.provider_payment_id) || payments[0];
  }

  // Called from the browser return URL. Never trusts query params: status is fetched from the provider API.
  async syncFromReturn(publicId, req) {
    const order = this.orderService.getByPublicId(publicId, req);
    const latest = this.paymentsRepo.getLatestForOrder(order.id);
    if (!latest) return { order, synced: false, result: 'no_payment' };
    if (!latest.provider_payment_id) return { order, synced: false, result: 'no_provider_payment_id' };
    if (latest.status === 'succeeded') {
      // Make sure a previously failed fulfilment (shortage) or state mismatch is reconciled.
      return { order: this.ordersRepo.findById(order.id), synced: false, result: 'already_succeeded' };
    }
    try {
      const provider = this.getProvider(latest.provider);
      const remote = await provider.getPayment(latest.provider_payment_id);
      const outcome = withTransaction(this.db, () => {
        const payment = this.paymentsRepo.findById(latest.id);
        const freshOrder = this.ordersRepo.findById(order.id);
        this.verifyRemoteAgainstLocal(freshOrder, payment, remote);
        return this.applyRemotePayment(payment, freshOrder, remote);
      });
      this.webhookRepo.logEvent({
        eventId: null, type: 'return_sync', paymentId: latest.provider_payment_id, orderNumber: order.order_number,
        provider: latest.provider, signatureValid: true, result: outcome.result,
        payload: JSON.stringify({ status: remote.status, amount: remote.amount, order_id: order.id }),
        processedAt: nowIso()
      });
      return { order: this.ordersRepo.findById(order.id), synced: true, result: outcome.result, outcome };
    } catch (error) {
      this.webhookRepo.logEvent({
        eventId: null, type: 'return_sync', paymentId: latest.provider_payment_id, orderNumber: order.order_number,
        provider: latest.provider, signatureValid: true, result: 'error', error: error.message,
        payload: JSON.stringify({ order_id: order.id })
      });
      if (this.logger) this.logger.warn('payment.return_sync_failed', { orderId: order.id, error: error.message });
      return { order: this.ordersRepo.findById(order.id), synced: false, result: 'error', error: error.message };
    }
  }

  getSucceededPaymentForOrder(orderId) {
    return this.paymentsRepo.getSucceededForOrder(orderId);
  }

  listRecentPayments() {
    return this.paymentsRepo.listRecent({ limit: 100 });
  }

  listWebhookEvents(filters = {}) {
    return this.webhookRepo.listRecent(filters);
  }
}
