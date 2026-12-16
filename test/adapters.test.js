import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createGateway } from '../gateway/app.js';
import { createEmulatorAdapter } from '../src/payments/adapters/emulator.js';
import { createYooKassaAdapter } from '../src/payments/adapters/yookassa.js';
import { PaymentGatewayError, WebhookVerificationError } from '../src/payments/errors.js';
import { signWebhook } from '../src/payments/signing.js';
import { freePort, listen } from './helpers.js';

const API_KEY = 'adapter-test-key';
const SECRET = 'adapter-test-secret';

async function startGateway() {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const gateway = createGateway({
    apiKey: API_KEY,
    webhookSecret: SECRET,
    publicBaseUrl: baseUrl,
    webhookUrl: 'http://127.0.0.1:1/unused',
    webhookDelayMs: 5,
    webhookRetryDelaysMs: [],
    webhookTimeoutMs: 200,
    duplicateWebhookGapMs: 5,
    delayedWebhookMs: 10,
    logger: null,
  });
  const server = await listen(gateway.app, port, '127.0.0.1');
  return { baseUrl, server, close: () => new Promise((resolve) => server.close(resolve)) };
}

function adapterFor(baseUrl, overrides = {}) {
  return createEmulatorAdapter({ baseUrl, apiKey: API_KEY, webhookSecret: SECRET, ...overrides });
}

function signHeaders(rawBody, { secret = SECRET, timestamp = Math.floor(Date.now() / 1000), eventId } = {}) {
  const headers = {
    'x-timestamp': String(timestamp),
    'x-signature': signWebhook(secret, String(timestamp), rawBody),
  };
  if (eventId) headers['x-event-id'] = eventId;
  return headers;
}

async function submitCard(baseUrl, confirmationUrl, cardNumber, action = 'pay') {
  const paymentId = new URL(confirmationUrl).pathname.split('/').pop();
  const body = new URLSearchParams({
    card_number: cardNumber, expiry: '12/30', cvc: '123', cardholder: 'ADAPTER TEST', action,
  });
  return fetch(`${baseUrl}/checkout/${paymentId}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, redirect: 'manual',
  });
}

test('emulator adapter: создание платежа, идемпотентность и получение статуса', async () => {
  const gw = await startGateway();
  try {
    const adapter = adapterFor(gw.baseUrl);
    assert.equal(adapter.name, 'emulator');
    const args = {
      amountKopecks: 219000, currency: 'RUB', description: 'Заказ ZM-TEST · ZombieShop',
      returnUrl: 'http://localhost:3000/pay/return?order=ZM-TEST', metadata: { order_id: 'ZM-TEST' },
      idempotenceKey: 'zshop-ZM-TEST-1',
    };
    const created = await adapter.createPayment(args);
    assert.match(created.id, /^pay_/);
    assert.equal(created.status, 'pending');
    assert.equal(created.paid, false);
    assert.equal(created.amountKopecks, 219000);
    assert.equal(created.currency, 'RUB');
    assert.equal(created.confirmationUrl, `${gw.baseUrl}/checkout/${created.id}`);
    assert.deepEqual(created.metadata, { order_id: 'ZM-TEST' });

    const repeated = await adapter.createPayment(args);
    assert.equal(repeated.id, created.id, 'одинаковый Idempotence-Key должен вернуть тот же платёж');

    await assert.rejects(
      adapter.createPayment({ ...args, amountKopecks: 1 }),
      (error) => error instanceof PaymentGatewayError && error.code === 'idempotence_key_conflict',
    );

    const pending = await adapter.getPayment(created.id);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.amountKopecks, 219000);

    const paidResponse = await submitCard(gw.baseUrl, created.confirmationUrl, '4242424242424242');
    assert.equal(paidResponse.status, 303);
    const paid = await adapter.getPayment(created.id);
    assert.equal(paid.status, 'succeeded');
    assert.equal(paid.paid, true);
    assert.equal(paid.amountKopecks, 219000);
    assert.equal(paid.currency, 'RUB');
    assert.equal(paid.errorCode, null);
  } finally {
    await gw.close();
  }
});

test('emulator adapter: отклонение карты возвращает код и сообщение ошибки', async () => {
  const gw = await startGateway();
  try {
    const adapter = adapterFor(gw.baseUrl);
    const created = await adapter.createPayment({
      amountKopecks: 129000, currency: 'RUB', idempotenceKey: 'declined-1',
      returnUrl: 'http://localhost:3000/return', description: 'Тест', metadata: {},
    });
    await submitCard(gw.baseUrl, created.confirmationUrl, '4000000000000002');
    const canceled = await adapter.getPayment(created.id);
    assert.equal(canceled.status, 'canceled');
    assert.equal(canceled.paid, false);
    assert.equal(canceled.errorCode, 'insufficient_funds');
    assert.equal(canceled.errorMessage, 'Недостаточно средств на карте');
    assert.equal(canceled.amountKopecks, 129000);
  } finally {
    await gw.close();
  }
});

test('emulator adapter: возврат средств, повтор возврата и валидация сумм', async () => {
  const gw = await startGateway();
  try {
    const adapter = adapterFor(gw.baseUrl);
    const created = await adapter.createPayment({
      amountKopecks: 100000, currency: 'RUB', idempotenceKey: 'refund-pay-1',
      returnUrl: 'http://localhost:3000/return', description: 'Возвратный тест', metadata: {},
    });
    await assert.rejects(
      adapter.createRefund({ gatewayPaymentId: created.id, amountKopecks: 100000, currency: 'RUB', reason: 'x', idempotenceKey: 'r0' }),
      (error) => error instanceof PaymentGatewayError && error.code === 'invalid_state',
    );

    await submitCard(gw.baseUrl, created.confirmationUrl, '4242424242424242');
    const partial = await adapter.createRefund({ gatewayPaymentId: created.id, amountKopecks: 30000, currency: 'RUB', reason: 'Часть 1', idempotenceKey: 'refund-k1' });
    assert.match(partial.id, /^ref_/);
    assert.equal(partial.status, 'succeeded');
    assert.equal(partial.amountKopecks, 30000);
    assert.equal(partial.paymentId, created.id);
    assert.equal(partial.reason, 'Часть 1');

    const same = await adapter.createRefund({ gatewayPaymentId: created.id, amountKopecks: 30000, currency: 'RUB', reason: 'Часть 1', idempotenceKey: 'refund-k1' });
    assert.equal(same.id, partial.id);

    const fetched = await adapter.getRefund(partial.id);
    assert.equal(fetched.status, 'succeeded');
    assert.equal(fetched.amountKopecks, 30000);

    await assert.rejects(
      adapter.createRefund({ gatewayPaymentId: created.id, amountKopecks: 80000, currency: 'RUB', reason: 'Слишком много', idempotenceKey: 'refund-k2' }),
      (error) => error instanceof PaymentGatewayError && error.code === 'invalid_amount',
    );
    const rest = await adapter.createRefund({ gatewayPaymentId: created.id, amountKopecks: 70000, currency: 'RUB', reason: 'Остаток', idempotenceKey: 'refund-k3' });
    assert.equal(rest.status, 'succeeded');
    assert.equal(rest.amountKopecks, 70000);
  } finally {
    await gw.close();
  }
});

test('emulator adapter: проверка подписи и структуры вебхука', async () => {
  const gw = await startGateway();
  try {
    const adapter = adapterFor(gw.baseUrl);
    const payload = {
      event_id: 'evt_adapter_1', type: 'payment.succeeded', created_at: new Date().toISOString(),
      object: { id: 'pay_abc', status: 'succeeded', paid: true, amount: { value: '100.00', currency: 'RUB' }, metadata: { order_id: 'ZM-1' } },
    };
    const rawBody = JSON.stringify(payload);

    const event = await adapter.verifyWebhook({ headers: signHeaders(rawBody, { eventId: 'evt_adapter_1' }), rawBody });
    assert.equal(event.eventId, 'evt_adapter_1');
    assert.equal(event.type, 'payment.succeeded');
    assert.equal(event.payment.id, 'pay_abc');
    assert.equal(event.payment.status, 'succeeded');
    assert.equal(event.payment.amountKopecks, 10000);
    assert.equal(event.payment.currency, 'RUB');
    assert.deepEqual(event.payment.metadata, { order_id: 'ZM-1' });

    const fallbackEventId = await adapter.verifyWebhook({ headers: signHeaders(rawBody), rawBody });
    assert.equal(fallbackEventId.eventId, 'evt_adapter_1', 'без X-Event-Id берётся event_id из тела');

    const refundBody = JSON.stringify({ event_id: 'evt_refund_1', type: 'refund.succeeded', object: { id: 'ref_1', payment_id: 'pay_abc', status: 'succeeded', amount: { value: '50.00', currency: 'RUB' }, reason: 'Возврат' } });
    const refundEvent = await adapter.verifyWebhook({ headers: signHeaders(refundBody, { eventId: 'evt_refund_1' }), rawBody: refundBody });
    assert.equal(refundEvent.type, 'refund.succeeded');
    assert.equal(refundEvent.refund.id, 'ref_1');
    assert.equal(refundEvent.refund.amountKopecks, 5000);
    assert.equal(refundEvent.refund.paymentId, 'pay_abc');

    const expectReject = async (headers, body, code) => {
      await assert.rejects(adapter.verifyWebhook({ headers, rawBody: body }), (error) => {
        assert.ok(error instanceof WebhookVerificationError);
        assert.equal(error.code, code);
        return true;
      });
    };
    await expectReject({}, rawBody, 'missing_signature_headers');
    await expectReject(signHeaders(rawBody, { secret: 'wrong', eventId: 'evt_adapter_1' }), rawBody, 'bad_signature');
    await expectReject(signHeaders(rawBody, { timestamp: Math.floor(Date.now() / 1000) - 301, eventId: 'evt_adapter_1' }), rawBody, 'timestamp_expired');
    await expectReject(signHeaders(rawBody, { eventId: 'other_id' }), rawBody, 'event_id_mismatch');
    await expectReject(signHeaders('{broken'), '{broken', 'invalid_payload');
    await expectReject(signHeaders(JSON.stringify({ event_id: 'e', type: 'payment.succeeded' })), JSON.stringify({ event_id: 'e', type: 'payment.succeeded' }), 'invalid_payload');
  } finally {
    await gw.close();
  }
});

test('emulator adapter: ошибки сети, таймаута и неверного API-ключа преобразуются в PaymentGatewayError', async () => {
  const gw = await startGateway();
  try {
    const wrongKey = createEmulatorAdapter({ baseUrl: gw.baseUrl, apiKey: 'wrong-key', webhookSecret: SECRET });
    await assert.rejects(
      wrongKey.getPayment('pay_x'),
      (error) => error instanceof PaymentGatewayError && error.httpStatus === 401 && error.retryable === false,
    );

    const offline = createEmulatorAdapter({ baseUrl: 'http://127.0.0.1:1', apiKey: API_KEY, webhookSecret: SECRET });
    await assert.rejects(
      offline.createPayment({ amountKopecks: 100, idempotenceKey: 'k' }),
      (error) => error instanceof PaymentGatewayError && error.code === 'gateway_unavailable' && error.retryable === true,
    );

    const timingOut = createEmulatorAdapter({
      baseUrl: gw.baseUrl, apiKey: API_KEY, webhookSecret: SECRET,
      fetchImpl: () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; },
    });
    await assert.rejects(
      timingOut.getPayment('pay_x'),
      (error) => error instanceof PaymentGatewayError && error.code === 'gateway_timeout' && error.retryable === true,
    );
  } finally {
    await gw.close();
  }
});

function startYooKassaStub(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const entry = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
        requests.push(entry);
        const result = handler(entry, requests.length);
        res.writeHead(result.status || 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result.body));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v3`,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

test('yookassa adapter: требует учётные данные и корректно формирует запросы к API', async () => {
  assert.throws(() => createYooKassaAdapter({ shopId: '', secretKey: '' }), /YOOKASSA_SHOP_ID/);

  const stub = await startYooKassaStub((req) => {
    if (req.method === 'POST' && req.url === '/v3/payments') {
      return {
        body: {
          id: 'yk_pay_1', status: 'pending', paid: false,
          amount: { value: '2190.00', currency: 'RUB' },
          confirmation: { type: 'redirect', confirmation_url: 'https://yoomoney.ru/checkout/payments/v2/contract?orderId=yk_pay_1' },
          metadata: req.body.metadata,
        },
      };
    }
    if (req.method === 'GET' && req.url === '/v3/payments/yk_pay_1') {
      return {
        body: {
          id: 'yk_pay_1', status: 'canceled', paid: false,
          amount: { value: '2190.00', currency: 'RUB' },
          cancellation_details: { party: 'issuer', reason: 'insufficient_funds' },
          metadata: { order_id: 'ZM-1' },
        },
      };
    }
    if (req.method === 'POST' && req.url === '/v3/refunds') {
      return {
        body: {
          id: 'yk_ref_1', payment_id: 'yk_pay_1', status: 'succeeded',
          amount: { value: '2190.00', currency: 'RUB' }, description: req.body.description,
        },
      };
    }
    if (req.method === 'GET' && req.url === '/v3/refunds/yk_ref_1') {
      return { body: { id: 'yk_ref_1', payment_id: 'yk_pay_1', status: 'succeeded', amount: { value: '2190.00', currency: 'RUB' }, description: 'Возврат' } };
    }
    return { status: 404, body: { code: 'not_found', description: 'Не найдено' } };
  });

  try {
    const adapter = createYooKassaAdapter({ shopId: 'shop-42', secretKey: 'live-secret', baseUrl: stub.baseUrl });
    assert.equal(adapter.name, 'yookassa');

    const created = await adapter.createPayment({
      amountKopecks: 219000, currency: 'RUB', description: 'Заказ ZM-1 · ZombieShop',
      returnUrl: 'http://localhost:3000/pay/return?order=ZM-1', metadata: { order_id: 'ZM-1' },
      idempotenceKey: 'zshop-ZM-1-1',
    });
    assert.equal(created.id, 'yk_pay_1');
    assert.equal(created.status, 'pending');
    assert.equal(created.amountKopecks, 219000);
    assert.equal(created.confirmationUrl, 'https://yoomoney.ru/checkout/payments/v2/contract?orderId=yk_pay_1');
    assert.deepEqual(created.metadata, { order_id: 'ZM-1' });

    const createReq = stub.requests[0];
    const expectedAuth = `Basic ${Buffer.from('shop-42:live-secret').toString('base64')}`;
    assert.equal(createReq.headers.authorization, expectedAuth);
    assert.equal(createReq.headers['idempotence-key'], 'zshop-ZM-1-1');
    assert.equal(createReq.headers['content-type'], 'application/json');
    assert.deepEqual(createReq.body, {
      amount: { value: '2190.00', currency: 'RUB' },
      capture: true,
      confirmation: { type: 'redirect', return_url: 'http://localhost:3000/pay/return?order=ZM-1' },
      description: 'Заказ ZM-1 · ZombieShop',
      metadata: { order_id: 'ZM-1' },
    });

    const canceled = await adapter.getPayment('yk_pay_1');
    assert.equal(canceled.status, 'canceled');
    assert.equal(canceled.paid, false);
    assert.equal(canceled.errorCode, 'insufficient_funds');
    assert.equal(canceled.errorMessage, 'Платёж отклонён: insufficient_funds');
    assert.equal(stub.requests[1].headers.authorization, expectedAuth);
    assert.equal(stub.requests[1].headers['idempotence-key'], undefined);

    const refund = await adapter.createRefund({
      gatewayPaymentId: 'yk_pay_1', amountKopecks: 219000, currency: 'RUB', reason: 'Возврат по заявке', idempotenceKey: 'return-7',
    });
    assert.equal(refund.id, 'yk_ref_1');
    assert.equal(refund.status, 'succeeded');
    assert.equal(refund.amountKopecks, 219000);
    assert.equal(refund.paymentId, 'yk_pay_1');
    assert.equal(refund.reason, 'Возврат по заявке');
    assert.deepEqual(stub.requests[2].body, {
      payment_id: 'yk_pay_1', amount: { value: '2190.00', currency: 'RUB' }, description: 'Возврат по заявке',
    });
    assert.equal(stub.requests[2].headers['idempotence-key'], 'return-7');

    const fetched = await adapter.getRefund('yk_ref_1');
    assert.equal(fetched.status, 'succeeded');
    assert.equal(fetched.amountKopecks, 219000);
  } finally {
    await stub.close();
  }
});

test('yookassa adapter: ошибки API классифицируются как повторяемые и неповторяемые', async () => {
  const stub = await startYooKassaStub((req) => {
    if (req.url === '/v3/payments/bad') return { status: 400, body: { code: 'invalid_request', description: 'Неверный запрос' } };
    if (req.url === '/v3/payments/broken') return { status: 500, body: { code: 'internal_server_error', description: 'Сбой на стороне ЮKassa' } };
    return { status: 429, body: { code: 'too_many_requests', description: 'Слишком много запросов' } };
  });
  try {
    const adapter = createYooKassaAdapter({ shopId: 's', secretKey: 'k', baseUrl: stub.baseUrl });
    await assert.rejects(adapter.getPayment('bad'), (error) => {
      assert.ok(error instanceof PaymentGatewayError);
      assert.equal(error.code, 'invalid_request');
      assert.equal(error.httpStatus, 400);
      assert.equal(error.retryable, false);
      assert.match(error.message, /Неверный запрос/);
      return true;
    });
    await assert.rejects(adapter.getPayment('broken'), (error) => error.retryable === true && error.httpStatus === 500);
    await assert.rejects(adapter.getPayment('busy'), (error) => error.retryable === true && error.httpStatus === 429);

    const offline = createYooKassaAdapter({ shopId: 's', secretKey: 'k', baseUrl: 'http://127.0.0.1:1/v3' });
    await assert.rejects(offline.getPayment('x'), (error) => error.code === 'gateway_unavailable' && error.retryable === true);
  } finally {
    await stub.close();
  }
});

test('yookassa adapter: вебхук не доверяет телу уведомления — статус перезапрашивается через API', async () => {
  const remotePayments = {
    yk_success: { id: 'yk_success', status: 'succeeded', paid: true, amount: { value: '1500.00', currency: 'RUB' }, metadata: { order_id: 'ZM-2' } },
    yk_pending: { id: 'yk_pending', status: 'pending', paid: false, amount: { value: '1500.00', currency: 'RUB' } },
  };
  const stub = await startYooKassaStub((req) => {
    const match = req.url.match(/^\/v3\/payments\/(.+)$/);
    if (req.method === 'GET' && match && remotePayments[match[1]]) return { body: remotePayments[match[1]] };
    if (req.method === 'GET' && req.url === '/v3/refunds/yk_ref_ok') {
      return { body: { id: 'yk_ref_ok', payment_id: 'yk_success', status: 'succeeded', amount: { value: '1500.00', currency: 'RUB' } } };
    }
    return { status: 404, body: { code: 'not_found', description: 'Не найдено' } };
  });
  try {
    const adapter = createYooKassaAdapter({ shopId: 's', secretKey: 'k', baseUrl: stub.baseUrl });

    const forgedSuccess = JSON.stringify({ type: 'payment.succeeded', event: 'payment.succeeded', object: { id: 'yk_pending', status: 'succeeded' } });
    const pendingEvent = await adapter.verifyWebhook({ headers: {}, rawBody: forgedSuccess });
    assert.equal(pendingEvent.type, 'payment.updated', 'подделанный статус в теле не должен превращаться в payment.succeeded');
    assert.equal(pendingEvent.payment.status, 'pending');
    assert.equal(pendingEvent.payment.amountKopecks, 150000);
    assert.equal(pendingEvent.verifiedViaApi, true);
    assert.equal(pendingEvent.eventId, 'yk:payment.succeeded:yk_pending:pending');

    const realNotification = JSON.stringify({ type: 'payment.succeeded', event: 'payment.succeeded', object: { id: 'yk_success' } });
    const successEvent = await adapter.verifyWebhook({ headers: {}, rawBody: realNotification });
    assert.equal(successEvent.type, 'payment.succeeded');
    assert.equal(successEvent.payment.status, 'succeeded');
    assert.equal(successEvent.payment.paid, true);
    assert.equal(successEvent.eventId, 'yk:payment.succeeded:yk_success:succeeded');

    const refundNotification = JSON.stringify({ type: 'refund.succeeded', event: 'refund.succeeded', object: { id: 'yk_ref_ok' } });
    const refundEvent = await adapter.verifyWebhook({ headers: {}, rawBody: refundNotification });
    assert.equal(refundEvent.type, 'refund.succeeded');
    assert.equal(refundEvent.refund.status, 'succeeded');
    assert.equal(refundEvent.refund.amountKopecks, 150000);

    await assert.rejects(
      adapter.verifyWebhook({ headers: {}, rawBody: 'not json' }),
      (error) => error instanceof WebhookVerificationError && error.code === 'invalid_payload',
    );
    await assert.rejects(
      adapter.verifyWebhook({ headers: {}, rawBody: JSON.stringify({ type: 'payment.succeeded' }) }),
      (error) => error instanceof WebhookVerificationError && error.code === 'invalid_payload',
    );
  } finally {
    await stub.close();
  }
});
