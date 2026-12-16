import { transaction, nowIso } from '../db.js';
import { generateKeyCode, generatePublicId } from '../lib/codes.js';
import { PaymentStateError, WebhookVerificationError } from '../payments/errors.js';

export function createPaymentService({ db, adapter, baseUrl, logger = console }) {
  const provider = adapter.name;
  const locks = new Map();
  const publicRoot = () => String(baseUrl).replace(/\/$/, '');

  function log(level, message) {
    const fn = logger && (logger[level] || logger.log);
    if (typeof fn === 'function') fn.call(logger, message);
  }

  async function withLock(key, fn) {
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    locks.set(key, current);
    await previous.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === current) locks.delete(key);
    }
  }

  const stmt = {
    orderByPublicId: db.prepare('SELECT * FROM orders WHERE public_id = :publicId'),
    orderById: db.prepare('SELECT * FROM orders WHERE id = :id'),
    updateOrderStatus: db.prepare('UPDATE orders SET status = :status, updated_at = :updatedAt WHERE id = :id'),
    markOrderPaid: db.prepare("UPDATE orders SET status = 'paid', paid_at = :paidAt, updated_at = :updatedAt WHERE id = :id"),
    orderItems: db.prepare('SELECT * FROM order_items WHERE order_id = :orderId ORDER BY id'),
    paymentById: db.prepare('SELECT * FROM payments WHERE id = :id'),
    paymentByGatewayId: db.prepare('SELECT * FROM payments WHERE gateway_payment_id = :gid AND provider = :provider'),
    paymentsForOrder: db.prepare('SELECT * FROM payments WHERE order_id = :orderId ORDER BY id'),
    pendingPaymentsForOrder: db.prepare("SELECT * FROM payments WHERE order_id = :orderId AND status IN ('pending', 'waiting_for_capture') ORDER BY id"),
    latestPendingPayment: db.prepare("SELECT * FROM payments WHERE order_id = :orderId AND status IN ('pending', 'waiting_for_capture') AND confirmation_url IS NOT NULL ORDER BY id DESC LIMIT 1"),
    succeededPaymentForOrder: db.prepare("SELECT * FROM payments WHERE order_id = :orderId AND status = 'succeeded' ORDER BY id DESC LIMIT 1"),
    paymentCount: db.prepare('SELECT COUNT(*) AS c FROM payments WHERE order_id = :orderId'),
    insertPayment: db.prepare('INSERT INTO payments (order_id, provider, gateway_payment_id, idempotence_key, amount_kopecks, currency, status, confirmation_url, created_at, updated_at) VALUES (:orderId, :provider, :gatewayPaymentId, :idempotenceKey, :amountKopecks, :currency, :status, :confirmationUrl, :createdAt, :updatedAt)'),
    updatePayment: db.prepare('UPDATE payments SET status = :status, paid_at = :paidAt, error_code = :errorCode, error_message = :errorMessage, updated_at = :updatedAt WHERE id = :id'),
    keyCount: db.prepare('SELECT COUNT(*) AS c FROM order_item_keys WHERE order_item_id = :orderItemId'),
    insertKey: db.prepare('INSERT INTO order_item_keys (order_item_id, code, created_at) VALUES (:orderItemId, :code, :createdAt)'),
    decrementStock: db.prepare('UPDATE product_variants SET stock = CASE WHEN stock >= :qty THEN stock - :qty ELSE 0 END WHERE id = :variantId'),
    bumpSales: db.prepare('UPDATE products SET sales_count = sales_count + :qty WHERE id = :productId'),
    refundById: db.prepare('SELECT * FROM refunds WHERE id = :id'),
    refundByKey: db.prepare('SELECT * FROM refunds WHERE idempotence_key = :key'),
    refundByGatewayId: db.prepare('SELECT * FROM refunds WHERE gateway_refund_id = :gid'),
    pendingRefundsForOrder: db.prepare("SELECT * FROM refunds WHERE order_id = :orderId AND status = 'pending' AND gateway_refund_id IS NOT NULL"),
    insertRefund: db.prepare('INSERT INTO refunds (payment_id, order_id, gateway_refund_id, idempotence_key, amount_kopecks, currency, status, reason, created_at, updated_at) VALUES (:paymentId, :orderId, :gatewayRefundId, :idempotenceKey, :amountKopecks, :currency, :status, :reason, :createdAt, :updatedAt)'),
    updateRefund: db.prepare('UPDATE refunds SET status = :status, updated_at = :updatedAt WHERE id = :id'),
    reservedRefundedSum: db.prepare("SELECT COALESCE(SUM(amount_kopecks), 0) AS s FROM refunds WHERE order_id = :orderId AND status IN ('succeeded', 'pending')"),
    succeededRefundedSum: db.prepare("SELECT COALESCE(SUM(amount_kopecks), 0) AS s FROM refunds WHERE order_id = :orderId AND status = 'succeeded'"),
    eventByKey: db.prepare('SELECT * FROM webhook_events WHERE provider = :provider AND event_id = :eventId'),
    insertEvent: db.prepare('INSERT INTO webhook_events (provider, event_id, type, gateway_payment_id, gateway_refund_id, signature_valid, status, result, payload, error, received_at) VALUES (:provider, :eventId, :type, :gatewayPaymentId, :gatewayRefundId, :signatureValid, :status, :result, :payload, :error, :receivedAt)'),
    updateEvent: db.prepare('UPDATE webhook_events SET status = :status, result = :result, error = :error WHERE id = :id'),
    returnById: db.prepare('SELECT * FROM return_requests WHERE id = :id'),
    updateReturn: db.prepare('UPDATE return_requests SET status = :status, admin_comment = :adminComment, refund_id = :refundId, updated_at = :updatedAt WHERE id = :id'),
  };

  function logRejectedWebhook(rawBody, error) {
    try {
      db.prepare('INSERT INTO webhook_events (provider, event_id, type, signature_valid, status, result, payload, error, received_at) VALUES (:provider, :eventId, :type, 0, :status, :result, :payload, :error, :receivedAt)').run({
        provider,
        eventId: `invalid-${generatePublicId('evt')}`,
        type: null,
        status: 'rejected',
        result: error.code || 'verification_failed',
        payload: String(rawBody || '').slice(0, 4000),
        error: error.message,
        receivedAt: nowIso(),
      });
    } catch (logError) {
      log('warn', `[payments] не удалось записать отклонённый вебхук: ${logError.message}`);
    }
  }

  function fulfillOrder(orderId, now) {
    const order = stmt.orderById.get({ id: orderId });
    if (!order || order.status === 'paid' || order.status === 'refund_pending' || order.status === 'refunded') return;
    const items = stmt.orderItems.all({ orderId });
    for (const item of items) {
      stmt.decrementStock.run({ qty: item.qty, variantId: item.variant_id });
      stmt.bumpSales.run({ qty: item.qty, productId: item.product_id });
      const existing = Number(stmt.keyCount.get({ orderItemId: item.id }).c);
      for (let i = existing; i < item.qty; i += 1) {
        stmt.insertKey.run({ orderItemId: item.id, code: generateKeyCode(), createdAt: now });
      }
    }
    stmt.markOrderPaid.run({ paidAt: now, updatedAt: now, id: orderId });
  }

  // Вызывается ТОЛЬКО внутри открытой транзакции. Возвращает { status, result, error? }.
  function applyPaymentOutcome(paymentId, outcome) {
    const payment = stmt.paymentById.get({ id: paymentId });
    const order = payment ? stmt.orderById.get({ id: payment.order_id }) : null;
    if (!payment || !order) return { status: 'ignored', result: 'unknown_payment' };
    const now = nowIso();

    if (outcome.amountKopecks == null || outcome.currency !== payment.currency) {
      return { status: 'rejected', result: 'amount_mismatch', error: 'Не удалось определить сумму или валюту платежа' };
    }
    if (outcome.amountKopecks !== payment.amount_kopecks) {
      return {
        status: 'rejected', result: 'amount_mismatch',
        error: `Сумма платежа ${outcome.amountKopecks} коп. не совпадает с суммой заказа ${payment.amount_kopecks} коп.`,
      };
    }

    const status = String(outcome.status || '');
    if (status === 'succeeded') {
      if (payment.status === 'succeeded') return { status: 'processed', result: 'already_succeeded' };
      if (payment.status === 'canceled') return { status: 'ignored', result: 'state_conflict', error: 'Платёж уже отменён — событие успеха проигнорировано' };
      stmt.updatePayment.run({ status: 'succeeded', paidAt: outcome.paidAt || now, errorCode: null, errorMessage: null, updatedAt: now, id: payment.id });
      fulfillOrder(order.id, now);
      return { status: 'processed', result: 'paid' };
    }
    if (status === 'canceled') {
      if (payment.status === 'canceled') return { status: 'processed', result: 'already_canceled' };
      if (payment.status === 'succeeded') return { status: 'ignored', result: 'state_conflict', error: 'Платёж уже успешен — событие отмены проигнорировано' };
      stmt.updatePayment.run({ status: 'canceled', paidAt: null, errorCode: outcome.errorCode || 'canceled', errorMessage: outcome.errorMessage || 'Платёж отменён', updatedAt: now, id: payment.id });
      if (order.status === 'awaiting_payment') stmt.updateOrderStatus.run({ status: 'payment_failed', updatedAt: now, id: order.id });
      return { status: 'processed', result: 'canceled' };
    }
    if (status === 'pending' || status === 'waiting_for_capture') {
      if (payment.status !== status) {
        stmt.updatePayment.run({ status, paidAt: null, errorCode: null, errorMessage: null, updatedAt: now, id: payment.id });
      }
      return { status: 'processed', result: 'pending' };
    }
    return { status: 'ignored', result: 'unknown_status' };
  }

  // Вызывается ТОЛЬКО внутри открытой транзакции.
  function applyRefundOutcome(refundId, outcome) {
    const refund = stmt.refundById.get({ id: refundId });
    if (!refund) return { status: 'ignored', result: 'unknown_refund' };
    const now = nowIso();
    const status = String(outcome.status || '');
    if (status === 'succeeded') {
      if (refund.status === 'succeeded') return { status: 'processed', result: 'already_succeeded' };
      stmt.updateRefund.run({ status: 'succeeded', updatedAt: now, id: refund.id });
      const refunded = Number(stmt.succeededRefundedSum.get({ orderId: refund.order_id }).s);
      const order = stmt.orderById.get({ id: refund.order_id });
      if (order && refunded >= order.total_kopecks) {
        stmt.updateOrderStatus.run({ status: 'refunded', updatedAt: now, id: order.id });
      }
      return { status: 'processed', result: 'refunded' };
    }
    if (status === 'canceled' || status === 'failed') {
      if (refund.status === 'succeeded') return { status: 'ignored', result: 'state_conflict', error: 'Возврат уже выполнен' };
      stmt.updateRefund.run({ status: 'canceled', updatedAt: now, id: refund.id });
      const order = stmt.orderById.get({ id: refund.order_id });
      if (order && order.status === 'refund_pending') stmt.updateOrderStatus.run({ status: 'paid', updatedAt: now, id: order.id });
      return { status: 'processed', result: 'refund_canceled' };
    }
    return { status: 'processed', result: 'pending' };
  }

  function applyPaymentEvent(event) {
    const p = event.payment;
    if (!p || !p.id) return { status: 'ignored', result: 'malformed_event' };
    const payment = stmt.paymentByGatewayId.get({ gid: p.id, provider });
    if (!payment) return { status: 'ignored', result: 'unknown_payment' };
    return applyPaymentOutcome(payment.id, {
      status: p.status, paid: p.paid, amountKopecks: p.amountKopecks, currency: p.currency,
      errorCode: p.errorCode, errorMessage: p.errorMessage,
    });
  }

  function applyRefundEvent(event) {
    const r = event.refund;
    if (!r || !r.id) return { status: 'ignored', result: 'malformed_event' };
    const refund = stmt.refundByGatewayId.get({ gid: r.id });
    if (!refund) return { status: 'ignored', result: 'unknown_refund' };
    return applyRefundOutcome(refund.id, { status: r.status, amountKopecks: r.amountKopecks, currency: r.currency });
  }

  function processEvent(event, rawBody) {
    return transaction(db, () => {
      const existing = stmt.eventByKey.get({ provider, eventId: event.eventId });
      if (existing) return { result: 'duplicate', status: 'duplicate', eventId: event.eventId, type: event.type };
      const info = stmt.insertEvent.run({
        provider,
        eventId: event.eventId,
        type: event.type,
        gatewayPaymentId: event.payment ? event.payment.id : null,
        gatewayRefundId: event.refund ? event.refund.id : null,
        signatureValid: 1,
        status: 'processing',
        result: null,
        payload: String(rawBody).slice(0, 8000),
        error: null,
        receivedAt: nowIso(),
      });
      const eventRowId = Number(info.lastInsertRowid);
      let outcome;
      if (event.type === 'payment.succeeded' || event.type === 'payment.canceled' || event.type === 'payment.updated') {
        outcome = applyPaymentEvent(event);
      } else if (event.type === 'refund.succeeded' || event.type === 'refund.canceled' || event.type === 'refund.updated') {
        outcome = applyRefundEvent(event);
      } else {
        outcome = { status: 'ignored', result: 'unknown_event_type' };
      }
      stmt.updateEvent.run({ status: outcome.status || 'processed', result: outcome.result, error: outcome.error || null, id: eventRowId });
      return { result: outcome.result, status: outcome.status, eventId: event.eventId, type: event.type };
    });
  }

  async function startPayment(orderPublicId) {
    const initial = stmt.orderByPublicId.get({ publicId: orderPublicId });
    if (!initial) throw new PaymentStateError('Заказ не найден', 'order_not_found');
    return withLock(`order:${initial.id}`, async () => {
      const order = stmt.orderById.get({ id: initial.id });
      if (order.status === 'paid') return { alreadyPaid: true, order, payment: null };
      if (order.status === 'refund_pending' || order.status === 'refunded') {
        throw new PaymentStateError('Заказ уже оплачен и находится в процессе возврата', 'invalid_state');
      }
      const existing = stmt.latestPendingPayment.get({ orderId: order.id });
      if (existing) return { alreadyPaid: false, reused: true, order, payment: existing };

      const attempts = Number(stmt.paymentCount.get({ orderId: order.id }).c);
      const idempotenceKey = `zshop-${order.public_id}-${attempts + 1}`;
      let created;
      try {
        created = await adapter.createPayment({
          amountKopecks: order.total_kopecks,
          currency: 'RUB',
          description: `Заказ ${order.public_id} · ZombieShop`,
          returnUrl: `${publicRoot()}/pay/return?order=${encodeURIComponent(order.public_id)}&token=${order.access_token}`,
          metadata: { order_id: order.public_id },
          idempotenceKey,
        });
      } catch (error) {
        log('error', `[payments] не удалось создать платёж для ${order.public_id}: ${error.message}`);
        throw error;
      }
      return transaction(db, () => {
        const now = nowIso();
        const info = stmt.insertPayment.run({
          orderId: order.id, provider, gatewayPaymentId: created.id, idempotenceKey,
          amountKopecks: order.total_kopecks, currency: 'RUB',
          status: created.status || 'pending', confirmationUrl: created.confirmationUrl,
          createdAt: now, updatedAt: now,
        });
        if (order.status !== 'awaiting_payment') {
          stmt.updateOrderStatus.run({ status: 'awaiting_payment', updatedAt: now, id: order.id });
        }
        return {
          alreadyPaid: false, reused: false,
          order: stmt.orderById.get({ id: order.id }),
          payment: stmt.paymentById.get({ id: Number(info.lastInsertRowid) }),
        };
      });
    });
  }

  async function handleWebhook({ headers, rawBody }) {
    let event;
    try {
      event = await adapter.verifyWebhook({ headers, rawBody });
    } catch (error) {
      if (error instanceof WebhookVerificationError) {
        logRejectedWebhook(rawBody, error);
        log('warn', `[payments] вебхук отклонён: ${error.code} — ${error.message}`);
      }
      throw error;
    }
    const processed = processEvent(event, rawBody);
    log('info', `[payments] вебхук ${event.type} (${event.eventId}): ${processed.result}`);
    return processed;
  }

  async function syncOrder(orderPublicId) {
    const initial = stmt.orderByPublicId.get({ publicId: orderPublicId });
    if (!initial) return null;
    return withLock(`order:${initial.id}`, async () => {
      const syncErrors = [];
      let changed = 0;

      const pendingPayments = stmt.pendingPaymentsForOrder.all({ orderId: initial.id });
      for (const payment of pendingPayments) {
        if (!payment.gateway_payment_id) continue;
        try {
          const remote = await adapter.getPayment(payment.gateway_payment_id);
          const outcome = {
            status: remote.status, paid: remote.paid, amountKopecks: remote.amountKopecks,
            currency: remote.currency, errorCode: remote.errorCode, errorMessage: remote.errorMessage,
          };
          const applied = transaction(db, () => applyPaymentOutcome(payment.id, outcome));
          if (applied.result === 'paid' || applied.result === 'canceled') changed += 1;
          if (applied.status === 'rejected') syncErrors.push(applied.error);
        } catch (error) {
          syncErrors.push(error.message);
          log('warn', `[payments] сверка платежа ${payment.gateway_payment_id} не удалась: ${error.message}`);
        }
      }

      const pendingRefunds = stmt.pendingRefundsForOrder.all({ orderId: initial.id });
      for (const refund of pendingRefunds) {
        try {
          const remote = await adapter.getRefund(refund.gateway_refund_id);
          const applied = transaction(db, () => applyRefundOutcome(refund.id, { status: remote.status, amountKopecks: remote.amountKopecks, currency: remote.currency }));
          if (applied.result === 'refunded' || applied.result === 'refund_canceled') changed += 1;
        } catch (error) {
          syncErrors.push(error.message);
          log('warn', `[payments] сверка возврата ${refund.gateway_refund_id} не удалась: ${error.message}`);
        }
      }

      return { order: stmt.orderById.get({ id: initial.id }), changed, syncErrors };
    });
  }

  async function createRefundForOrder(order, { reason, idempotenceKey }) {
    const payment = stmt.succeededPaymentForOrder.get({ orderId: order.id });
    if (!payment) throw new PaymentStateError('По заказу нет успешного платежа', 'no_paid_payment');
    const reserved = Number(stmt.reservedRefundedSum.get({ orderId: order.id }).s);
    const remaining = order.total_kopecks - reserved;
    if (remaining <= 0) throw new PaymentStateError('Заказ уже полностью возвращён', 'already_refunded');

    let refundRow = stmt.refundByKey.get({ key: idempotenceKey });
    if (refundRow && refundRow.status === 'succeeded') return refundRow;

    if (!refundRow) {
      let created;
      try {
        created = await adapter.createRefund({
          gatewayPaymentId: payment.gateway_payment_id,
          amountKopecks: remaining,
          currency: payment.currency,
          reason: String(reason || '').slice(0, 250),
          idempotenceKey,
        });
      } catch (error) {
        log('error', `[payments] возврат по заказу ${order.public_id} не создан: ${error.message}`);
        throw error;
      }
      refundRow = transaction(db, () => {
        const now = nowIso();
        const info = stmt.insertRefund.run({
          paymentId: payment.id, orderId: order.id, gatewayRefundId: created.id, idempotenceKey,
          amountKopecks: remaining, currency: payment.currency, status: 'pending',
          reason: String(reason || '').slice(0, 250), createdAt: now, updatedAt: now,
        });
        const row = stmt.refundById.get({ id: Number(info.lastInsertRowid) });
        applyRefundOutcome(row.id, { status: created.status, amountKopecks: created.amountKopecks, currency: created.currency });
        return stmt.refundById.get({ id: row.id });
      });
      return refundRow;
    }

    if (refundRow.status === 'pending' && refundRow.gateway_refund_id) {
      try {
        const remote = await adapter.getRefund(refundRow.gateway_refund_id);
        refundRow = transaction(db, () => {
          applyRefundOutcome(refundRow.id, { status: remote.status, amountKopecks: remote.amountKopecks, currency: remote.currency });
          return stmt.refundById.get({ id: refundRow.id });
        });
      } catch (error) {
        log('warn', `[payments] не удалось обновить статус возврата ${refundRow.gateway_refund_id}: ${error.message}`);
      }
    }
    return refundRow;
  }

  function requestReturn({ orderPublicId, userId, reason, comment }) {
    const order = stmt.orderByPublicId.get({ publicId: orderPublicId });
    if (!order) throw new PaymentStateError('Заказ не найден', 'order_not_found');
    if (order.user_id !== userId) throw new PaymentStateError('Нет доступа к этому заказу', 'forbidden');
    if (order.status !== 'paid') throw new PaymentStateError('Возврат можно оформить только для оплаченного заказа', 'invalid_state');
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new PaymentStateError('Укажите причину возврата', 'invalid_reason');
    const existing = db.prepare("SELECT id FROM return_requests WHERE order_id = :orderId AND status = 'pending'").get({ orderId: order.id });
    if (existing) throw new PaymentStateError('Заявка на возврат по этому заказу уже создана', 'return_exists');
    return transaction(db, () => {
      const now = nowIso();
      const info = db.prepare('INSERT INTO return_requests (order_id, user_id, reason, comment, status, created_at, updated_at) VALUES (:orderId, :userId, :reason, :comment, :status, :createdAt, :updatedAt)').run({
        orderId: order.id, userId, reason: cleanReason.slice(0, 500), comment: comment ? String(comment).trim().slice(0, 1000) : null,
        status: 'pending', createdAt: now, updatedAt: now,
      });
      stmt.updateOrderStatus.run({ status: 'refund_pending', updatedAt: now, id: order.id });
      return stmt.returnById.get({ id: Number(info.lastInsertRowid) });
    });
  }

  async function approveReturn(returnId, { adminComment = null } = {}) {
    const request = stmt.returnById.get({ id: returnId });
    if (!request) throw new PaymentStateError('Заявка на возврат не найдена', 'return_not_found');
    if (request.status !== 'pending') throw new PaymentStateError('Заявка уже обработана', 'return_already_processed');
    return withLock(`order:${request.order_id}`, async () => {
      const order = stmt.orderById.get({ id: request.order_id });
      if (!order) throw new PaymentStateError('Заказ не найден', 'order_not_found');
      const freshRequest = stmt.returnById.get({ id: returnId });
      if (freshRequest.status !== 'pending') throw new PaymentStateError('Заявка уже обработана', 'return_already_processed');
      const reason = `${freshRequest.reason}${freshRequest.comment ? ' — ' + freshRequest.comment : ''}`;
      const refund = await createRefundForOrder(order, { reason: `Возврат по заказу ${order.public_id}: ${reason}`, idempotenceKey: `return-${freshRequest.id}` });
      const updated = transaction(db, () => {
        const status = refund.status === 'succeeded' ? 'approved' : 'pending';
        stmt.updateReturn.run({ status, adminComment: adminComment || null, refundId: refund.id, updatedAt: nowIso(), id: freshRequest.id });
        return stmt.returnById.get({ id: freshRequest.id });
      });
      return { returnRequest: updated, refund };
    });
  }

  function rejectReturn(returnId, { adminComment = null } = {}) {
    return transaction(db, () => {
      const request = stmt.returnById.get({ id: returnId });
      if (!request) throw new PaymentStateError('Заявка на возврат не найдена', 'return_not_found');
      if (request.status !== 'pending') throw new PaymentStateError('Заявка уже обработана', 'return_already_processed');
      const order = stmt.orderById.get({ id: request.order_id });
      if (order && order.status === 'refunded') throw new PaymentStateError('Возврат по заявке уже выполнен', 'already_refunded');
      const now = nowIso();
      stmt.updateReturn.run({ status: 'rejected', adminComment: adminComment || null, refundId: request.refund_id || null, updatedAt: now, id: returnId });
      if (order && order.status === 'refund_pending') stmt.updateOrderStatus.run({ status: 'paid', updatedAt: now, id: order.id });
      return stmt.returnById.get({ id: returnId });
    });
  }

  async function refundOrderByAdmin(orderId, { reason = 'Возврат по решению администрации' } = {}) {
    const order = stmt.orderById.get({ id: orderId });
    if (!order) throw new PaymentStateError('Заказ не найден', 'order_not_found');
    if (order.status !== 'paid') throw new PaymentStateError('Возврат возможен только для оплаченного заказа', 'invalid_state');
    return withLock(`order:${order.id}`, async () => {
      const refund = await createRefundForOrder(order, { reason, idempotenceKey: `order-${order.id}-refund-${Number(stmt.reservedRefundedSum.get({ orderId: order.id }).s) + 1}` });
      return { refund, order: stmt.orderById.get({ id: order.id }) };
    });
  }

  return {
    provider,
    startPayment,
    handleWebhook,
    syncOrder,
    requestReturn,
    approveReturn,
    rejectReturn,
    refundOrderByAdmin,
    statements: stmt,
  };
}
