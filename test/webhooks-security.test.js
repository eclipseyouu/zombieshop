import test from 'node:test';
import assert from 'node:assert/strict';
import { signWebhook } from '../src/payments/signing.js';
import {
  Agent, EMULATOR_WEBHOOK_SECRET, createTestEnv, createGuestOrder, startPayment,
  buildWebhookEvent, postSignedWebhook, fetchOrderStatus, getOrderRow, waitFor,
} from './helpers.js';

async function setupPendingPayment(env, agent) {
  const order = await createGuestOrder(agent);
  await startPayment(agent, order);
  const payment = env.rt.db.prepare(`
    SELECT p.* FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.public_id = ? ORDER BY p.id DESC
  `).get(order.publicId);
  assert.ok(payment, 'платёж должен быть создан');
  return { order, payment };
}

function keyCount(env, publicId) {
  return Number(env.rt.db.prepare(`
    SELECT COUNT(*) AS c FROM order_item_keys k
    JOIN order_items oi ON oi.id = k.order_item_id
    JOIN orders o ON o.id = oi.order_id WHERE o.public_id = ?
  `).get(publicId).c);
}

test('webhook: запрос без заголовков подписи отклоняется с 401 и фиксируется в журнале', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { order, payment } = await setupPendingPayment(env, agent);
    const body = JSON.stringify(buildWebhookEvent({ id: payment.gateway_payment_id, amountKopecks: payment.amount_kopecks }));

    const response = await postSignedWebhook(env, body, { timestamp: null, signature: null });
    assert.equal(response.status, 401);
    assert.equal(response.data.code, 'missing_signature_headers');

    await sleepSec(0.05);
    const rejected = env.rt.db.prepare("SELECT * FROM webhook_events WHERE status = 'rejected' ORDER BY id DESC LIMIT 1").get();
    assert.ok(rejected, 'отклонённый вебхук должен быть записан в журнал');
    assert.equal(rejected.signature_valid, 0);
    assert.equal(rejected.result, 'missing_signature_headers');
    assert.equal(getOrderRow(env, order.publicId).status, 'awaiting_payment');
    assert.equal(keyCount(env, order.publicId), 0);
  } finally {
    await env.close();
  }
});

test('webhook: неверная подпись, подделанное тело и просроченная метка времени отклоняются', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { order, payment } = await setupPendingPayment(env, agent);
    const event = buildWebhookEvent({ id: payment.gateway_payment_id, amountKopecks: payment.amount_kopecks });
    const body = JSON.stringify(event);

    const wrongSecret = await postSignedWebhook(env, body, { secret: 'not-the-secret' });
    assert.equal(wrongSecret.status, 401);
    assert.equal(wrongSecret.data.code, 'bad_signature');

    const validSignature = signWebhook(EMULATOR_WEBHOOK_SECRET, String(Math.floor(Date.now() / 1000)), body);
    const tampered = await postSignedWebhook(env, body.replace('"RUB"', '"USD"'), { signature: validSignature });
    assert.equal(tampered.status, 401);
    assert.equal(tampered.data.code, 'bad_signature');

    const oldTimestamp = String(Math.floor(Date.now() / 1000) - 3600);
    const expired = await postSignedWebhook(env, body, { timestamp: oldTimestamp });
    assert.equal(expired.status, 401);
    assert.equal(expired.data.code, 'timestamp_expired');

    const futureTimestamp = String(Math.floor(Date.now() / 1000) + 3600);
    const future = await postSignedWebhook(env, body, { timestamp: futureTimestamp });
    assert.equal(future.status, 401);
    assert.equal(future.data.code, 'timestamp_expired');

    const mismatch = await postSignedWebhook(env, body, { eventId: 'evt_header_mismatch' });
    assert.equal(mismatch.status, 401);
    assert.equal(mismatch.data.code, 'event_id_mismatch');

    const rejectedRows = env.rt.db.prepare("SELECT COUNT(*) AS c FROM webhook_events WHERE status = 'rejected'").get().c;
    assert.equal(Number(rejectedRows), 5);
    assert.equal(getOrderRow(env, order.publicId).status, 'awaiting_payment');
    assert.equal(keyCount(env, order.publicId), 0);
  } finally {
    await env.close();
  }
});

test('webhook: некорректный JSON и событие без объекта отклоняются', async () => {
  const env = await createTestEnv();
  try {
    const raw = '{not-json';
    const badJson = await postSignedWebhook(env, raw);
    assert.equal(badJson.status, 401);
    assert.equal(badJson.data.code, 'invalid_payload');

    const noObject = await postSignedWebhook(env, JSON.stringify({ event_id: 'evt_x', type: 'payment.succeeded', object: null }));
    assert.equal(noObject.status, 401);
    assert.equal(noObject.data.code, 'invalid_payload');
  } finally {
    await env.close();
  }
});

test('webhook: событие для неизвестного платежа игнорируется и не меняет заказ', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { order, payment } = await setupPendingPayment(env, agent);
    const event = buildWebhookEvent({ id: 'pay_unknown_123', amountKopecks: payment.amount_kopecks });
    const response = await postSignedWebhook(env, JSON.stringify(event), { eventId: event.event_id });
    assert.equal(response.status, 200);
    assert.equal(response.data.result, 'unknown_payment');
    assert.equal(response.data.status, 'ignored');
    assert.equal(getOrderRow(env, order.publicId).status, 'awaiting_payment');
    assert.equal(keyCount(env, order.publicId), 0);
  } finally {
    await env.close();
  }
});

test('webhook: сумма в событии не совпадает с суммой заказа — событие отклоняется, заказ не оплачен', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { order, payment } = await setupPendingPayment(env, agent);
    const event = buildWebhookEvent({
      id: payment.gateway_payment_id,
      amountKopecks: payment.amount_kopecks - 100,
    });
    const response = await postSignedWebhook(env, JSON.stringify(event), { eventId: event.event_id });
    assert.equal(response.status, 200);
    assert.equal(response.data.result, 'amount_mismatch');
    assert.equal(response.data.status, 'rejected');

    const row = env.rt.db.prepare('SELECT * FROM webhook_events WHERE event_id = ?').get(event.event_id);
    assert.equal(row.status, 'rejected');
    assert.equal(row.result, 'amount_mismatch');
    assert.match(row.error, /не совпадает/);
    assert.equal(getOrderRow(env, order.publicId).status, 'awaiting_payment');
    assert.equal(keyCount(env, order.publicId), 0);
    const paymentRow = env.rt.db.prepare('SELECT status FROM payments WHERE id = ?').get(payment.id);
    assert.equal(paymentRow.status, 'pending');

    const currencyMismatch = buildWebhookEvent({ id: payment.gateway_payment_id, amountKopecks: payment.amount_kopecks, currency: 'USD' });
    const second = await postSignedWebhook(env, JSON.stringify(currencyMismatch), { eventId: currencyMismatch.event_id });
    assert.equal(second.data.result, 'amount_mismatch');
    assert.equal(getOrderRow(env, order.publicId).status, 'awaiting_payment');
  } finally {
    await env.close();
  }
});

test('webhook: корректно подписанное событие оплаты зачисляет заказ ровно один раз (идемпотентность)', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { order, payment } = await setupPendingPayment(env, agent);
    const event = buildWebhookEvent({
      id: payment.gateway_payment_id,
      amountKopecks: payment.amount_kopecks,
      eventId: 'evt_fixed_success_1',
      metadata: { order_id: order.publicId },
    });
    const body = JSON.stringify(event);

    const first = await postSignedWebhook(env, body, { eventId: event.event_id });
    assert.equal(first.status, 200);
    assert.equal(first.data.result, 'paid');
    assert.equal(first.data.status, 'processed');
    assert.equal(getOrderRow(env, order.publicId).status, 'paid');
    assert.equal(keyCount(env, order.publicId), 1);

    const replay = await postSignedWebhook(env, body, { eventId: event.event_id });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.result, 'duplicate');
    assert.equal(keyCount(env, order.publicId), 1);

    const sameEventNewId = buildWebhookEvent({ id: payment.gateway_payment_id, amountKopecks: payment.amount_kopecks, eventId: 'evt_second_success_2' });
    const repeat = await postSignedWebhook(env, JSON.stringify(sameEventNewId), { eventId: sameEventNewId.event_id });
    assert.equal(repeat.status, 200);
    assert.equal(repeat.data.result, 'already_succeeded');
    assert.equal(keyCount(env, order.publicId), 1);

    const stored = env.rt.db.prepare('SELECT * FROM webhook_events WHERE event_id = ?').all('evt_fixed_success_1');
    assert.equal(stored.length, 1);
  } finally {
    await env.close();
  }
});

test('webhook: конфликт состояний — отмена после успеха и успех после отмены игнорируются', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { order, payment } = await setupPendingPayment(env, agent);
    const paidEvent = buildWebhookEvent({ id: payment.gateway_payment_id, amountKopecks: payment.amount_kopecks, eventId: 'evt_paid_a' });
    await postSignedWebhook(env, JSON.stringify(paidEvent), { eventId: paidEvent.event_id });

    const cancelAfterPaid = buildWebhookEvent({
      id: payment.gateway_payment_id, status: 'canceled', type: 'payment.canceled',
      amountKopecks: payment.amount_kopecks, eventId: 'evt_cancel_late',
    });
    const conflict = await postSignedWebhook(env, JSON.stringify(cancelAfterPaid), { eventId: cancelAfterPaid.event_id });
    assert.equal(conflict.status, 200);
    assert.equal(conflict.data.result, 'state_conflict');
    assert.equal(conflict.data.status, 'ignored');
    assert.equal(getOrderRow(env, order.publicId).status, 'paid');
    assert.equal(env.rt.db.prepare('SELECT status FROM payments WHERE id = ?').get(payment.id).status, 'succeeded');

    const agent2 = new Agent(env);
    const second = await setupPendingPayment(env, agent2);
    const cancelFirst = buildWebhookEvent({
      id: second.payment.gateway_payment_id, status: 'canceled', type: 'payment.canceled',
      amountKopecks: second.payment.amount_kopecks, eventId: 'evt_cancel_b',
    });
    const canceled = await postSignedWebhook(env, JSON.stringify(cancelFirst), { eventId: cancelFirst.event_id });
    assert.equal(canceled.data.result, 'canceled');
    assert.equal(getOrderRow(env, second.order.publicId).status, 'payment_failed');

    const successAfterCancel = buildWebhookEvent({
      id: second.payment.gateway_payment_id, amountKopecks: second.payment.amount_kopecks, eventId: 'evt_success_late',
    });
    const ignored = await postSignedWebhook(env, JSON.stringify(successAfterCancel), { eventId: successAfterCancel.event_id });
    assert.equal(ignored.data.result, 'state_conflict');
    assert.equal(ignored.data.status, 'ignored');
    assert.equal(getOrderRow(env, second.order.publicId).status, 'payment_failed');
    assert.equal(keyCount(env, second.order.publicId), 0);
  } finally {
    await env.close();
  }
});

test('webhook: неизвестный тип события подтверждается, но ничего не меняет', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { order, payment } = await setupPendingPayment(env, agent);
    const event = buildWebhookEvent({ id: payment.gateway_payment_id, amountKopecks: payment.amount_kopecks, eventId: 'evt_unknown_type' });
    event.type = 'payout.succeeded';
    const response = await postSignedWebhook(env, JSON.stringify(event), { eventId: event.event_id });
    assert.equal(response.status, 200);
    assert.equal(response.data.result, 'unknown_event_type');
    assert.equal(getOrderRow(env, order.publicId).status, 'awaiting_payment');
    assert.equal(keyCount(env, order.publicId), 0);
  } finally {
    await env.close();
  }
});

test('webhook: статус заказа по API без токена недоступен', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const order = await createGuestOrder(agent);
    const anonymous = new Agent(env);
    const denied = await anonymous.get(`/api/orders/${order.publicId}/status`);
    assert.equal(denied.status, 404);
    const wrongToken = await anonymous.get(`/api/orders/${order.publicId}/status?token=wrong-token`);
    assert.equal(wrongToken.status, 404);
    const allowed = await agent.get(`/api/orders/${order.publicId}/status?token=${order.token}`);
    assert.equal(allowed.status, 200);
    const data = allowed.json();
    assert.equal(data.wallet, undefined);
    assert.equal(data.status, 'awaiting_payment');
  } finally {
    await env.close();
  }
});

test('webhook: CSRF-защита форм — POST без токена отклоняется', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const order = await createGuestOrder(agent);
    const noCsrf = await agent.post(`/order/${order.publicId}/pay`, { token: order.token });
    assert.equal(noCsrf.status, 403);
    const status = await fetchOrderStatus(agent, order);
    assert.equal(status.status, 'awaiting_payment');
  } finally {
    await env.close();
  }
});

test('webhook: health-check сообщает провайдера', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const health = await agent.get('/api/health');
    assert.equal(health.status, 200);
    const data = health.json();
    assert.equal(data.ok, true);
    assert.equal(data.provider, 'emulator');
  } finally {
    await env.close();
  }
});

function sleepSec(seconds) {
  return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}
