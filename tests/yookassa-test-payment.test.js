import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import request from 'supertest';
import { createTestStack, newAgent, csrfFor, addToCart } from './helpers.js';

async function startFakeYooKassa() {
  const payments = new Map();
  const requests = [];
  let seq = 0;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'POST' && req.url === '/payments') {
      const id = `yk_${++seq}`;
      const payment = {
        id,
        status: 'pending',
        paid: false,
        amount: body.amount,
        metadata: body.metadata || {},
        recipient: { account_id: '123456' },
        confirmation: { type: 'redirect', confirmation_url: `https://yookassa.example/pay/${id}` }
      };
      payments.set(id, payment);
      return send(200, payment);
    }
    const match = /^\/payments\/([^/?]+)$/.exec(req.url);
    if (req.method === 'GET' && match) {
      const payment = payments.get(decodeURIComponent(match[1]));
      return payment ? send(200, payment) : send(404, { description: 'not found' });
    }
    return send(404, { description: 'unknown route' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    payments,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('checkout hides test-pay controls and test payment is disabled by default', async () => {
  const stack = await createTestStack({ gateway: false });
  try {
    const agent = newAgent(stack.app);
    const csrf = await csrfFor(agent, '/');
    await addToCart(agent, csrf, 1, 1);

    const checkout = await agent.get('/checkout');
    assert.equal(checkout.status, 200);
    assert.doesNotMatch(checkout.text, /ТЕСТ ОПЛАТА/);
    assert.doesNotMatch(checkout.text, /testIdempotencyKey/);
    assert.doesNotMatch(checkout.text, /data-test-checkout-submit/);
    assert.doesNotMatch(checkout.text, /Тестовая оплата/);

    const res = await agent.post('/api/orders')
      .set('X-CSRF-Token', csrf)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ email: 'test@example.com', customerName: '', testPayment: true });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'TEST_PAYMENT_DISABLED');
    assert.equal(stack.services.orderRepo.stats().orders_count, 0);
  } finally {
    await stack.close();
  }
});

test('test payment works only when explicitly enabled for QA and stays hidden in UI', async () => {
  const stack = await createTestStack({
    gateway: false,
    env: { TEST_PAYMENT_ENABLED: 'true', DELIVERY_MODE: 'inventory' }
  });
  try {
    const now = new Date().toISOString();
    stack.db.prepare(`INSERT INTO inventory_keys (variant_id, key_code, status, created_at, updated_at) VALUES (1, 'REAL-KEY-1', 'available', ?, ?)`).run(now, now);
    const agent = newAgent(stack.app);
    const csrf = await csrfFor(agent, '/');
    await addToCart(agent, csrf, 1, 1);

    const checkout = await agent.get('/checkout');
    assert.equal(checkout.status, 200);
    assert.doesNotMatch(checkout.text, /ТЕСТ ОПЛАТА/);
    assert.doesNotMatch(checkout.text, /testIdempotencyKey/);
    assert.doesNotMatch(checkout.text, /data-test-checkout-submit/);

    const res = await agent.post('/api/orders')
      .set('X-CSRF-Token', csrf)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ email: 'test@example.com', customerName: '', testPayment: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.order.is_test, true);
    assert.equal(res.body.order.total, 1);
    assert.equal(res.body.order.status, 'fulfilled');

    const order = stack.services.orderRepo.findByPublicId(res.body.order.public_id);
    assert.equal(order.is_test, 1);
    assert.equal(order.total, 1);
    assert.equal(order.discount, order.subtotal - 1);
    const payment = stack.services.paymentsRepo.getLatestForOrder(order.id);
    assert.equal(payment.provider, 'test');
    assert.equal(payment.status, 'succeeded');
    assert.equal(payment.amount, 1);
    assert.equal(payment.provider_payment_id, `test_${order.public_id}`);
    const deliveries = stack.db.prepare('SELECT * FROM deliveries WHERE order_id = ?').all(order.id);
    assert.ok(deliveries.length >= 1);
    const key = stack.db.prepare("SELECT status FROM inventory_keys WHERE key_code = 'REAL-KEY-1'").get();
    assert.equal(key.status, 'available');
    assert.equal(stack.services.orderRepo.stats().orders_count, 0);

    const page = await agent.get(`/order/${order.public_id}`);
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /ТЕСТ/);
    assert.doesNotMatch(page.text, /тестовый заказ/i);
  } finally {
    await stack.close();
  }
});

test('YooKassa webhook verifies through API and fulfills a real order', async () => {
  const fake = await startFakeYooKassa();
  const stack = await createTestStack({
    gateway: false,
    env: {
      PAYMENT_PROVIDER: 'yookassa',
      YOOKASSA_SHOP_ID: '123456',
      YOOKASSA_SECRET_KEY: 'yk-secret',
      YOOKASSA_API_URL: fake.url,
      YOOKASSA_RETURN_URL: 'https://shop.example/payment/return?from=checkout'
    }
  });
  try {
    const agent = newAgent(stack.app);
    const csrf = await csrfFor(agent, '/');
    await addToCart(agent, csrf, 1, 1);
    const created = await agent.post('/api/orders')
      .set('X-CSRF-Token', csrf)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ email: 'yk@example.com', customerName: 'Yoo Buyer', testPayment: false });
    assert.equal(created.status, 201);
    const publicId = created.body.order.public_id;
    const order = stack.services.orderRepo.findByPublicId(publicId);
    assert.equal(order.payment_provider, 'yookassa');

    const payRes = await agent.post(`/api/orders/${publicId}/pay`).set('X-CSRF-Token', csrf).send({});
    assert.equal(payRes.status, 200);
    assert.match(payRes.body.confirmation_url, /^https:\/\/yookassa\.example\/pay\//);
    const createReq = fake.requests.find((r) => r.method === 'POST' && r.url === '/payments');
    assert.ok(createReq);
    assert.equal(createReq.headers.authorization, `Basic ${Buffer.from('123456:yk-secret').toString('base64')}`);
    assert.ok(createReq.headers['idempotency-key']);
    assert.equal(createReq.body.confirmation.return_url, `https://shop.example/payment/return?from=checkout&order=${publicId}`);

    const payment = stack.services.paymentsRepo.getLatestForOrder(order.id);
    assert.equal(payment.provider, 'yookassa');
    assert.equal(payment.status, 'pending');
    const remote = fake.payments.get(payment.provider_payment_id);
    remote.status = 'succeeded';
    remote.paid = true;

    const webhook = await request(stack.app)
      .post('/api/webhooks/yookassa')
      .send({ event: 'payment.succeeded', object: { id: remote.id, status: 'succeeded', metadata: remote.metadata } });
    assert.equal(webhook.status, 200);
    assert.equal(webhook.body.status, 'processed');

    const fulfilled = stack.services.orderRepo.findById(order.id);
    assert.equal(fulfilled.status, 'fulfilled');
    assert.ok(stack.services.deliveryService.listByOrder(order.id).length >= 1);
    const log = stack.services.webhookRepo.listRecent({ limit: 5 }).find((e) => e.provider === 'yookassa');
    assert.ok(log);
    assert.equal(log.result, 'processed');

    const duplicate = await request(stack.app)
      .post('/api/webhooks/yookassa')
      .send({ event: 'payment.succeeded', object: { id: remote.id, status: 'succeeded' } });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.status, 'duplicate');
    assert.equal(stack.services.deliveryService.listByOrder(order.id).length, 1);
  } finally {
    await stack.close();
    await fake.close();
  }
});

test('YooKassa webhook rejects a payment amount mismatch and does not trust the notification', async () => {
  const fake = await startFakeYooKassa();
  const stack = await createTestStack({
    gateway: false,
    env: {
      PAYMENT_PROVIDER: 'yookassa',
      YOOKASSA_SHOP_ID: '123456',
      YOOKASSA_SECRET_KEY: 'yk-secret',
      YOOKASSA_API_URL: fake.url
    }
  });
  try {
    const agent = newAgent(stack.app);
    const csrf = await csrfFor(agent, '/');
    await addToCart(agent, csrf, 1, 1);
    const created = await agent.post('/api/orders')
      .set('X-CSRF-Token', csrf)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ email: 'mismatch@example.com', customerName: 'Buyer' });
    const publicId = created.body.order.public_id;
    const order = stack.services.orderRepo.findByPublicId(publicId);
    const payRes = await agent.post(`/api/orders/${publicId}/pay`).set('X-CSRF-Token', csrf).send({});
    assert.equal(payRes.status, 200);
    const payment = stack.services.paymentsRepo.getLatestForOrder(order.id);
    const remote = fake.payments.get(payment.provider_payment_id);
    const originalAmount = remote.amount;
    remote.status = 'succeeded';
    remote.amount = { value: '999.99', currency: 'RUB' };

    const webhook = await request(stack.app)
      .post('/api/webhooks/yookassa')
      .send({ event: 'payment.succeeded', object: { id: remote.id, status: 'succeeded', amount: remote.amount } });
    assert.equal(webhook.status, 400);
    assert.equal(webhook.body.status, 'rejected');
    const unchanged = stack.services.orderRepo.findById(order.id);
    assert.equal(unchanged.status, 'pending');
    assert.equal(stack.services.deliveryService.listByOrder(order.id).length, 0);

    remote.amount = originalAmount;
    remote.status = 'canceled';
    remote.cancellation_details = { reason: 'canceled_by_user', party: 'yoo_money' };
    const canceled = await request(stack.app)
      .post('/api/webhooks/yookassa')
      .send({ event: 'payment.canceled', object: { id: remote.id, status: 'canceled' } });
    assert.equal(canceled.status, 200);
    assert.equal(stack.services.orderRepo.findById(order.id).status, 'cancelled');
  } finally {
    await stack.close();
    await fake.close();
  }
});

test('YooKassa API verification rejects another shop recipient and malformed notification', async () => {
  const fake = await startFakeYooKassa();
  const stack = await createTestStack({
    gateway: false,
    env: {
      YOOKASSA_SHOP_ID: 'expected-shop',
      YOOKASSA_SECRET_KEY: 'yk-secret',
      YOOKASSA_API_URL: fake.url
    }
  });
  try {
    fake.payments.set('foreign', {
      id: 'foreign', status: 'succeeded', amount: { value: '10.00', currency: 'RUB' },
      metadata: {}, recipient: { account_id: 'another-shop' }
    });
    const provider = stack.services.paymentService.getProvider('yookassa');
    await assert.rejects(() => provider.getPayment('foreign'), (error) => error.code === 'PAYMENT_RECIPIENT_MISMATCH');

    const malformed = await request(stack.app).post('/api/webhooks/yookassa').send({ event: 'payment.succeeded' });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.status, 'invalid_payload');

    const unknown = await request(stack.app)
      .post('/api/webhooks/yookassa')
      .send({ event: 'refund.succeeded', object: { id: 'foreign' } });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.body.status, 'ignored');
  } finally {
    await stack.close();
    await fake.close();
  }
});
