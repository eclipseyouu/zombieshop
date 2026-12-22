import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createTestStack, waitFor, gatewayScenario } from './helpers.js';

function api(stack, method, path, { body, key, auth = true, secret } = {}) {
  const headers = {};
  if (auth) headers.Authorization = `Bearer ${secret ?? stack.config.zombiePay.apiSecret}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  return fetch(`${stack.gwBase}/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  }).then(async (res) => ({ status: res.status, body: await res.json() }));
}

function paymentPayload(stack, overrides = {}) {
  return {
    amount: 219000,
    currency: 'RUB',
    order_number: `ZMB-2026-${crypto.randomInt(10000, 99999)}`,
    description: 'Тестовый платёж',
    return_url: `${stack.shopBase}/payment/return`,
    metadata: { order_public_id: crypto.randomBytes(6).toString('hex') },
    ...overrides
  };
}

async function createPayment(stack, overrides = {}) {
  const key = overrides.__key || `idem_${crypto.randomUUID()}`;
  const payload = { ...paymentPayload(stack, overrides) };
  delete payload.__key;
  const res = await api(stack, 'POST', '/payments', { body: payload, key });
  assert.ok([200, 201].includes(res.status), `unexpected create status ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

async function waitForDeliveries(stack, predicate, label = 'gateway deliveries') {
  return waitFor(() => {
    const rows = stack.gatewayApp.db.prepare('SELECT * FROM gateway_webhook_events ORDER BY id').all();
    return predicate(rows) ? rows : null;
  }, { timeout: 6000, label });
}

test('gateway health, home page and API auth', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const health = await fetch(`${stack.gwBase}/health`);
  assert.equal(health.status, 200);
  const home = await fetch(`${stack.gwBase}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /ZombiePay/);

  const fontsCss = await fetch(`${stack.gwBase}/fonts/fonts.css`);
  assert.equal(fontsCss.status, 200);
  assert.match(fontsCss.headers.get('content-type') || '', /text\/css/);

  const noKey = await api(stack, 'POST', '/payments', { body: paymentPayload(stack), key: 'k1', auth: false });
  assert.equal(noKey.status, 401);
  assert.equal(noKey.body.error.code, 'unauthorized');

  const wrongKey = await api(stack, 'GET', '/payments/pay_missing', { secret: 'wrong-secret' });
  assert.equal(wrongKey.status, 401);

  const unknown = await api(stack, 'GET', '/payments/pay_missing');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'payment_not_found');

  const unknownRoute = await api(stack, 'GET', '/nope');
  assert.equal(unknownRoute.status, 404);
});

test('gateway create payment validation errors', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const noKey = await api(stack, 'POST', '/payments', { body: paymentPayload(stack) });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.code, 'idempotency_key_required');

  const cases = [
    [{ amount: 0 }, 'invalid_amount'],
    [{ amount: -100 }, 'invalid_amount'],
    [{ amount: 10.5 }, 'invalid_amount'],
    [{ amount: 'abc' }, 'invalid_amount'],
    [{ currency: 'USD' }, 'invalid_currency'],
    [{ order_number: '' }, 'invalid_order_number'],
    [{ return_url: 'javascript:alert(1)' }, 'invalid_return_url'],
    [{ metadata: ['x'] }, 'invalid_metadata']
  ];
  for (const [override, code] of cases) {
    const res = await api(stack, 'POST', '/payments', { body: paymentPayload(stack, override), key: `bad_${code}_${crypto.randomUUID()}` });
    assert.equal(res.status, 400, `expected 400 for ${code}`);
    assert.equal(res.body.error.code, code);
  }

  const badJson = await fetch(`${stack.gwBase}/api/v1/payments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stack.config.zombiePay.apiSecret}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'raw-json' },
    body: '{not-json'
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, 'invalid_json');
});

test('gateway create payment is idempotent and retrievable', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const payload = paymentPayload(stack);
  const key = `idem_${crypto.randomUUID()}`;
  const first = await api(stack, 'POST', '/payments', { body: payload, key });
  assert.equal(first.status, 201);
  assert.match(first.body.id, /^pay_/);
  assert.equal(first.body.status, 'pending');
  assert.equal(first.body.amount, 219000);
  assert.ok(first.body.confirmation_url.includes('/checkout/'));
  assert.ok(tokenOf(first.body).length >= 16);

  const replay = await api(stack, 'POST', '/payments', { body: payload, key });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, first.body.id);

  const other = await createPayment(stack);
  assert.notEqual(other.id, first.body.id);

  const fetched = await api(stack, 'GET', `/payments/${first.body.id}`);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.id, first.body.id);
  assert.equal(fetched.body.currency, 'RUB');

  const list = await api(stack, 'GET', `/payments/${first.body.id}/refunds`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.data, []);
});

test('gateway checkout: success scenario finalizes payment and delivers webhook', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const payment = await createPayment(stack);
  const token = tokenOf(payment);
  const page = await fetch(payment.confirmation_url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /ZombiePay/);
  assert.match(html, /checkout/i);

  const pay = await gatewayScenario(stack, payment.confirmation_url, 'success');
  assert.equal(pay.statusCode, 200);
  assert.equal(pay.body.status, 'succeeded');
  assert.equal(pay.body.pending, false);

  const second = await gatewayScenario(stack, payment.confirmation_url, 'success');
  assert.equal(second.statusCode, 409);
  assert.equal(second.body.error.code, 'payment_not_pending');

  const status = await fetch(`${stack.gwBase}/checkout/${token}/status`);
  assert.equal(status.status, 200);
  const statusJson = await status.json();
  assert.equal(statusJson.status, 'succeeded');
  assert.match(statusJson.redirect_url, /status=succeeded/);

  const fetched = await api(stack, 'GET', `/payments/${payment.id}`);
  assert.equal(fetched.body.status, 'succeeded');
  assert.ok(fetched.body.paid_at);

  const rows = await waitForDeliveries(stack, (r) => r.length === 1 && r[0].status === 'delivered', 'success webhook delivered');
  assert.equal(rows[0].type, 'payment.succeeded');
  assert.equal(rows[0].attempts, 1);
  assert.equal(rows[0].last_status_code, 200);

  assert.equal(await fetch(`${stack.gwBase}/checkout/${token}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' }).then((r) => r.status), 400);
  assert.equal(await fetch(`${stack.gwBase}/checkout/no-such-token/status`).then((r) => r.status), 404);
});

test('gateway declined and insufficient_funds scenarios', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const declined = await createPayment(stack);
  const res = await gatewayScenario(stack, declined.confirmation_url, 'declined');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'failed');
  assert.equal(res.body.error_code, 'CARD_DECLINED');

  const declinedRow = (await api(stack, 'GET', `/payments/${declined.id}`)).body;
  assert.equal(declinedRow.status, 'failed');
  assert.equal(declinedRow.error_code, 'CARD_DECLINED');

  const funds = await createPayment(stack);
  const fundsRes = await gatewayScenario(stack, funds.confirmation_url, 'insufficient_funds');
  assert.equal(fundsRes.body.status, 'failed');
  assert.equal(fundsRes.body.error_code, 'INSUFFICIENT_FUNDS');

  const rows = await waitForDeliveries(stack, (r) => r.length === 2 && r.every((x) => x.status === 'delivered'), 'failed webhooks');
  assert.deepEqual(rows.map((r) => r.type).sort(), ['payment.failed', 'payment.failed']);

  const invalidScenario = await createPayment(stack);
  const invalid = await gatewayScenario(stack, invalidScenario.confirmation_url, 'hacked');
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.error.code, 'invalid_scenario');
});

test('gateway cancelled and expired scenarios plus cancel API', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const userCancel = await createPayment(stack);
  const res = await gatewayScenario(stack, userCancel.confirmation_url, 'cancelled');
  assert.equal(res.body.status, 'cancelled');
  assert.equal(res.body.error_code, 'CANCELLED_BY_USER');

  const expired = await createPayment(stack);
  const exp = await gatewayScenario(stack, expired.confirmation_url, 'expired');
  assert.equal(exp.body.status, 'expired');
  assert.equal(exp.body.error_code, 'PAYMENT_EXPIRED');
  assert.equal((await api(stack, 'GET', `/payments/${expired.id}`)).body.status, 'expired');

  const merchantCancel = await createPayment(stack);
  const cancel = await api(stack, 'POST', `/payments/${merchantCancel.id}/cancel`);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');
  assert.equal(cancel.body.error_code, 'CANCELLED_BY_MERCHANT');
  const repeatCancel = await api(stack, 'POST', `/payments/${merchantCancel.id}/cancel`);
  assert.equal(repeatCancel.status, 200);
  assert.equal(repeatCancel.body.status, 'cancelled');

  const cancelPage = await fetch(`${stack.gwBase}/checkout/${tokenOf(merchantCancel)}/cancel`, { method: 'POST' });
  assert.equal(cancelPage.status, 200);

  await waitForDeliveries(stack, (r) => r.length === 3 && r.every((x) => x.status === 'delivered'), 'cancel/expire webhooks');
  const types = stack.gatewayApp.db.prepare('SELECT type FROM gateway_webhook_events ORDER BY id').all().map((r) => r.type).sort();
  assert.deepEqual(types, ['payment.cancelled', 'payment.cancelled', 'payment.expired']);

  const paid = await createPayment(stack);
  await gatewayScenario(stack, paid.confirmation_url, 'success');
  const cancelPaid = await api(stack, 'POST', `/payments/${paid.id}/cancel`);
  assert.equal(cancelPaid.status, 409);
  assert.equal(cancelPaid.body.error.code, 'payment_already_succeeded');

  const missing = await api(stack, 'POST', '/payments/pay_missing/cancel');
  assert.equal(missing.status, 404);
});

test('gateway delayed scenario settles asynchronously', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const payment = await createPayment(stack);
  const res = await gatewayScenario(stack, payment.confirmation_url, 'delayed');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'processing');
  assert.equal(res.body.pending, true);

  const processing = await fetch(`${stack.gwBase}/checkout/${tokenOf(payment)}/status`).then((r) => r.json());
  assert.ok(['processing', 'succeeded'].includes(processing.status));
  assert.match(res.body.redirect_url, /status=processing/);

  await waitFor(async () => {
    const row = (await api(stack, 'GET', `/payments/${payment.id}`)).body;
    return row.status === 'succeeded' ? row : null;
  }, { label: 'delayed payment succeeded' });
  await waitForDeliveries(stack, (r) => r.length === 1 && r[0].status === 'delivered' && r[0].type === 'payment.succeeded', 'delayed webhook');
});

test('gateway duplicate_webhook scenario enqueues two copies of the same event', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const payment = await createPayment(stack);
  const res = await gatewayScenario(stack, payment.confirmation_url, 'duplicate_webhook');
  assert.equal(res.body.status, 'succeeded');

  const rows = await waitForDeliveries(stack, (r) => r.length === 2 && r.every((x) => x.status === 'delivered'), 'duplicate webhooks');
  assert.equal(rows[0].event_id, rows[1].event_id);
  assert.equal(rows[0].payload, rows[1].payload);
  assert.equal(rows.filter((r) => r.event_id === rows[0].event_id).length, 2);

});

test('gateway retry_webhook scenario retries after rejected delivery', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const payment = await createPayment(stack);
  const res = await gatewayScenario(stack, payment.confirmation_url, 'retry_webhook');
  assert.equal(res.body.status, 'succeeded');

  const rows = await waitForDeliveries(stack, (r) => r.length === 1 && r[0].status === 'delivered', 'retry webhook delivered');
  assert.equal(rows[0].attempts, 2);
  assert.equal(rows[0].last_status_code, 200);
});

test('gateway refunds: success, idempotency, validation and simulated failure', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const payment = await createPayment(stack, { amount: 150000 });
  await gatewayScenario(stack, payment.confirmation_url, 'success');

  const noKey = await api(stack, 'POST', `/payments/${payment.id}/refunds`, { body: { amount: 150000 } });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.code, 'idempotency_key_required');

  const tooMuch = await api(stack, 'POST', `/payments/${payment.id}/refunds`, { body: { amount: 150001 }, key: crypto.randomUUID() });
  assert.equal(tooMuch.status, 400);
  assert.equal(tooMuch.body.error.code, 'refund_amount_exceeded');

  const zero = await api(stack, 'POST', `/payments/${payment.id}/refunds`, { body: { amount: 0 }, key: crypto.randomUUID() });
  assert.equal(zero.status, 400);
  assert.equal(zero.body.error.code, 'invalid_amount');

  const refundKey = `refund_${crypto.randomUUID()}`;
  const refund = await api(stack, 'POST', `/payments/${payment.id}/refunds`, { body: { amount: 150000, reason: 'Тест' }, key: refundKey });
  assert.equal(refund.status, 201);
  assert.equal(refund.body.status, 'succeeded');
  assert.match(refund.body.id, /^ref_/);
  assert.equal(refund.body.payment_id, payment.id);

  const replay = await api(stack, 'POST', `/payments/${payment.id}/refunds`, { body: { amount: 150000 }, key: refundKey });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, refund.body.id);

  const otherPayment = await createPayment(stack);
  const conflict = await api(stack, 'POST', `/payments/${otherPayment.id}/refunds`, { body: { amount: 100 }, key: refundKey });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'idempotency_conflict');

  const exceededAgain = await api(stack, 'POST', `/payments/${payment.id}/refunds`, { body: { amount: 100 }, key: crypto.randomUUID() });
  assert.equal(exceededAgain.status, 400);
  assert.equal(exceededAgain.body.error.code, 'refund_amount_exceeded');

  const list = await api(stack, 'GET', `/payments/${payment.id}/refunds`);
  assert.equal(list.body.data.length, 1);

  const secondPayment = await createPayment(stack);
  const unpaid = await api(stack, 'POST', `/payments/${secondPayment.id}/refunds`, { body: { amount: 1000 }, key: crypto.randomUUID() });
  assert.equal(unpaid.status, 409);
  assert.equal(unpaid.body.error.code, 'payment_not_refundable');

  await gatewayScenario(stack, secondPayment.confirmation_url, 'success');
  const failingKey = `refund_fail_${crypto.randomUUID()}`;
  const failing = await api(stack, 'POST', `/payments/${secondPayment.id}/refunds`, {
    body: { amount: 1000, simulate_failure: true, reason: 'Сбой банка' }, key: failingKey
  });
  assert.equal(failing.status, 201);
  assert.equal(failing.body.status, 'failed');
  assert.match(failing.body.error_message, /отклонил возврат/i);

  const afterFailure = await api(stack, 'GET', `/payments/${secondPayment.id}/refunds`);
  assert.equal(afterFailure.body.data[0].status, 'failed');
  const retrySuccess = await api(stack, 'POST', `/payments/${secondPayment.id}/refunds`, {
    body: { amount: 1000, reason: 'Повтор' }, key: `refund_retry_${crypto.randomUUID()}`
  });
  assert.equal(retrySuccess.status, 201);
  assert.equal(retrySuccess.body.status, 'succeeded');
});

test('gateway dashboard helper methods expose recent data', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const payment = await createPayment(stack);
  const service = stack.gatewayService;
  const recent = service.listRecentPayments(10);
  assert.ok(recent.some((p) => p.id === payment.id));
  const stats = service.stats();
  assert.ok((stats.paymentsByStatus.pending || 0) >= 1);
  assert.ok(stats.webhooksByStatus);
});

function tokenOf(payment) {
  return String(payment.confirmation_url || '').split('/checkout/')[1] || '';
}
