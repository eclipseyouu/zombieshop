import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Agent, CARDS, createTestEnv, createGuestOrder, payOrder, fetchOrderStatus, waitFor, sleep,
  getProductBySlug, getOrderRow, startPayment, openGatewayPage, submitGatewayForm,
} from './helpers.js';

const KEY_RE = /^ZMB-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

function orderPaymentRows(env, publicId) {
  return env.rt.db.prepare(`
    SELECT p.* FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.public_id = ? ORDER BY p.id
  `).all(publicId);
}

function orderKeyRows(env, publicId) {
  return env.rt.db.prepare(`
    SELECT k.* FROM order_item_keys k
    JOIN order_items oi ON oi.id = k.order_item_id
    JOIN orders o ON o.id = oi.order_id
    WHERE o.public_id = ? ORDER BY k.id
  `).all(publicId);
}

test('payment flow: гость оплачивает заказ успешной картой и получает цифровые ключи', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const before = getProductBySlug(env, 'chatgpt-plus');
    const variantBefore = before.variants[0];
    const productBefore = before.product;

    const order = await createGuestOrder(agent, { slug: 'chatgpt-plus', variantId: variantBefore.id, qty: 1 });
    const created = getOrderRow(env, order.publicId);
    assert.equal(created.status, 'awaiting_payment');
    assert.equal(orderKeyRows(env, order.publicId).length, 0);

    const { gatewayPaymentId, returnLocation } = await payOrder(env, agent, order, CARDS.success);
    assert.match(returnLocation, /^http:\/\/localhost:\d+\/pay\/return\?/);

    const status = await waitFor(async () => {
      const data = await fetchOrderStatus(agent, order);
      return data.status === 'paid' ? data : null;
    }, { label: 'order paid' });

    assert.equal(status.statusLabel, 'Оплачен');
    assert.equal(status.paid, true);
    assert.equal(status.keys.length, 1);
    assert.match(status.keys[0], KEY_RE);

    const row = getOrderRow(env, order.publicId);
    assert.ok(row.paid_at, 'paid_at должен быть заполнен');

    const payments = orderPaymentRows(env, order.publicId);
    assert.equal(payments.length, 1);
    assert.equal(payments[0].gateway_payment_id, gatewayPaymentId);
    assert.equal(payments[0].status, 'succeeded');
    assert.equal(payments[0].amount_kopecks, created.total_kopecks);

    const variantAfter = env.rt.db.prepare('SELECT * FROM product_variants WHERE id = ?').get(variantBefore.id);
    assert.equal(variantAfter.stock, variantBefore.stock - 1);
    const productAfter = env.rt.db.prepare('SELECT * FROM products WHERE id = ?').get(productBefore.id);
    assert.equal(productAfter.sales_count, productBefore.sales_count + 1);

    const orderPage = await agent.get(order.path);
    assert.equal(orderPage.status, 200);
    assert.match(orderPage.text, /Оплачен/);
    assert.ok(orderPage.text.includes(status.keys[0]), 'код активации должен отображаться на странице заказа');

    const event = await waitFor(
      () => env.rt.db.prepare("SELECT * FROM webhook_events WHERE gateway_payment_id = ? AND status != 'rejected'").get(gatewayPaymentId),
      { label: 'payment.succeeded webhook event' },
    );
    assert.equal(event.signature_valid, 1);
    assert.equal(event.type, 'payment.succeeded');
    assert.equal(event.status, 'processed');
    assert.ok(['paid', 'already_succeeded'].includes(event.result), `неожиданный результат обработки: ${event.result}`);
    const events = env.rt.db.prepare("SELECT * FROM webhook_events WHERE gateway_payment_id = ? AND status != 'rejected'").all(gatewayPaymentId);
    assert.equal(events.length, 1);
  } finally {
    await env.close();
  }
});

test('payment flow: количество ключей равно количеству товара, ключи уникальны', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { variants } = getProductBySlug(env, 'chatgpt-plus');
    const order = await createGuestOrder(agent, { slug: 'chatgpt-plus', variantId: variants[0].id, qty: 2 });
    await payOrder(env, agent, order, CARDS.success);
    const status = await waitFor(async () => {
      const data = await fetchOrderStatus(agent, order);
      return data.status === 'paid' ? data : null;
    }, { label: 'order paid' });
    assert.equal(status.keys.length, 2);
    assert.notEqual(status.keys[0], status.keys[1]);
    for (const key of status.keys) assert.match(key, KEY_RE);
  } finally {
    await env.close();
  }
});

test('payment flow: отклонение карты (недостаточно средств), повторная оплата проходит', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const { variants, product } = getProductBySlug(env, 'chatgpt-plus');
    const order = await createGuestOrder(agent, { slug: 'chatgpt-plus', variantId: variants[0].id, qty: 1 });
    await payOrder(env, agent, order, CARDS.insufficient);

    const failed = await waitFor(async () => {
      const data = await fetchOrderStatus(agent, order);
      return data.status === 'payment_failed' ? data : null;
    }, { label: 'order payment_failed' });
    assert.equal(failed.keys.length, 0);
    assert.match(failed.paymentError || '', /Недостаточно средств/);
    assert.equal(getOrderRow(env, order.publicId).status, 'payment_failed');
    assert.equal(orderKeyRows(env, order.publicId).length, 0);
    assert.equal(env.rt.db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variants[0].id).stock, variants[0].stock);
    assert.equal(env.rt.db.prepare('SELECT sales_count FROM products WHERE id = ?').get(product.id).sales_count, product.sales_count);

    const retry = await payOrder(env, agent, order, CARDS.success);
    const paid = await waitFor(async () => {
      const data = await fetchOrderStatus(agent, order);
      return data.status === 'paid' ? data : null;
    }, { label: 'order paid after retry' });
    assert.equal(paid.keys.length, 1);
    const payments = orderPaymentRows(env, order.publicId);
    assert.equal(payments.length, 2);
    assert.deepEqual(payments.map((p) => p.status), ['canceled', 'succeeded']);
    assert.notEqual(payments[0].idempotence_key, payments[1].idempotence_key);
    assert.equal(payments[1].gateway_payment_id, retry.gatewayPaymentId);
    assert.equal(orderKeyRows(env, order.publicId).length, 1);
  } finally {
    await env.close();
  }
});

test('payment flow: отмена платежа на странице шлюза переводит заказ в payment_failed', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const order = await createGuestOrder(agent);
    const confirmationUrl = await startPayment(agent, order);
    assert.ok(confirmationUrl.startsWith(`${env.gatewayUrl}/checkout/`));
    const gatewayPage = await openGatewayPage(agent, confirmationUrl);
    assert.equal(gatewayPage.page.status, 200);
    assert.match(gatewayPage.page.text, /ZombiePay/);

    const canceled = await submitGatewayForm(agent, confirmationUrl, { action: 'cancel' });
    assert.equal(canceled.status, 303);
    assert.match(canceled.location, /status=canceled/);

    const state = await waitFor(async () => {
      const data = await fetchOrderStatus(agent, order);
      return data.status === 'payment_failed' ? data : null;
    }, { label: 'order payment_failed after cancel' });
    assert.equal(orderKeyRows(env, order.publicId).length, 0);
    assert.ok(state.paymentStatus === 'canceled');
  } finally {
    await env.close();
  }
});

test('payment flow: потерянный вебхук — статус подтягивается сверкой по API (сценарий 0119)', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const order = await createGuestOrder(agent);
    const { gatewayPaymentId } = await payOrder(env, agent, order, CARDS.gatewayError);
    sleep(150);
    const eventsBefore = env.rt.db.prepare('SELECT COUNT(*) AS c FROM webhook_events WHERE gateway_payment_id = ?').get(gatewayPaymentId).c;
    assert.equal(Number(eventsBefore), 0, 'шлюз не должен отправлять вебхук в этом сценарии');

    const status = await fetchOrderStatus(agent, order);
    assert.equal(status.status, 'payment_failed');
    assert.match(status.paymentError || '', /Внутренняя ошибка/);
    const payments = orderPaymentRows(env, order.publicId);
    assert.equal(payments[0].status, 'canceled');
    assert.equal(payments[0].error_code, 'internal_error');

    await sleep(120);
    const eventsAfter = env.rt.db.prepare('SELECT COUNT(*) AS c FROM webhook_events WHERE gateway_payment_id = ?').get(gatewayPaymentId).c;
    assert.equal(Number(eventsAfter), 0);
  } finally {
    await env.close();
  }
});

test('payment flow: задержанный вебхук — заказ оплачен сверкой, поздний вебхук не дублирует ключи (сценарий 0127)', async () => {
  const env = await createTestEnv({ delayedWebhookMs: 500 });
  try {
    const agent = new Agent(env);
    const order = await createGuestOrder(agent);
    const { gatewayPaymentId } = await payOrder(env, agent, order, CARDS.delayed);

    const status = await fetchOrderStatus(agent, order);
    assert.equal(status.status, 'paid', 'сверка по API должна подтвердить оплату до прихода вебхука');
    assert.equal(status.keys.length, 1);

    const event = await waitFor(() => env.rt.db.prepare("SELECT * FROM webhook_events WHERE gateway_payment_id = ? AND status != 'rejected'").get(gatewayPaymentId), { timeout: 5000, label: 'delayed webhook event' });
    assert.equal(event.type, 'payment.succeeded');
    assert.equal(event.result, 'already_succeeded');
    assert.equal(orderKeyRows(env, order.publicId).length, 1);
    assert.equal(orderPaymentRows(env, order.publicId).length, 1);
    assert.equal(getOrderRow(env, order.publicId).status, 'paid');
  } finally {
    await env.close();
  }
});

test('payment flow: дублирующийся вебхук обрабатывается один раз (сценарий 0101)', async () => {
  const env = await createTestEnv({ duplicateWebhookGapMs: 30 });
  try {
    const agent = new Agent(env);
    const before = getProductBySlug(env, 'chatgpt-plus');
    const order = await createGuestOrder(agent);
    const { gatewayPaymentId } = await payOrder(env, agent, order, CARDS.duplicate);
    const status = await waitFor(async () => {
      const data = await fetchOrderStatus(agent, order);
      return data.status === 'paid' ? data : null;
    }, { label: 'order paid' });

    await waitFor(async () => {
      const count = Number(env.rt.db.prepare("SELECT COUNT(*) AS c FROM webhook_events WHERE gateway_payment_id = ? AND status IN ('processed','ignored','duplicate')").get(gatewayPaymentId).c);
      return count >= 1;
    }, { label: 'first webhook stored' });
    await sleep(250);

    const events = env.rt.db.prepare("SELECT * FROM webhook_events WHERE gateway_payment_id = ? AND status != 'rejected'").all(gatewayPaymentId);
    assert.equal(events.length, 1, 'событие с тем же event_id должно храниться один раз');
    assert.equal(orderKeyRows(env, order.publicId).length, 1);
    assert.equal(orderPaymentRows(env, order.publicId).length, 1);
    const stockAfter = env.rt.db.prepare('SELECT stock FROM product_variants WHERE id = (SELECT variant_id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.public_id = ?)').get(order.publicId).stock;
    assert.equal(stockAfter, before.variants[0].stock - 1, 'остаток должен уменьшиться ровно на 1');
    assert.equal(status.keys.length, 1);
  } finally {
    await env.close();
  }
});

test('payment flow: повторный вызов /pay переиспользует ожидающий платёж и не создаёт дубликат', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const order = await createGuestOrder(agent);
    const first = await startPayment(agent, order);
    const second = await startPayment(agent, order);
    assert.equal(first, second);
    assert.equal(orderPaymentRows(env, order.publicId).length, 1);
  } finally {
    await env.close();
  }
});

test('payment flow: страница возврата с оплаты показывает ссылку опроса статуса и открывается без ошибок', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const order = await createGuestOrder(agent);
    const { returnLocation } = await payOrder(env, agent, order, CARDS.success);
    const page = await agent.get(returnLocation);
    assert.equal(page.status, 200);
    assert.equal(page.text.includes('/api/orders/'), true);
    assert.match(page.text, /data-poll-url/);
    assert.equal(page.text.includes('/js/pay-return.js'), true);
    await waitFor(async () => (await fetchOrderStatus(agent, order)).status === 'paid', { label: 'paid' });
  } finally {
    await env.close();
  }
});
