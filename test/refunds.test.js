import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Agent, CARDS, createTestEnv, createGuestOrder, payOrder, fetchOrderStatus, waitFor, sleep,
  registerUser, loginAdmin, getOrderRow, startPayment,
} from './helpers.js';

async function paidOrderForUser(env, agent, email) {
  const order = await createGuestOrder(agent, { email, name: 'Тестовый Покупатель' });
  await payOrder(env, agent, order, CARDS.success);
  await waitFor(async () => (await fetchOrderStatus(agent, order)).status === 'paid', { label: 'order paid' });
  return order;
}

function returnsFor(env, publicId) {
  return env.rt.db.prepare(`
    SELECT rr.* FROM return_requests rr JOIN orders o ON o.id = rr.order_id WHERE o.public_id = ? ORDER BY rr.id
  `).all(publicId);
}

function refundsFor(env, publicId) {
  return env.rt.db.prepare(`
    SELECT r.* FROM refunds r JOIN orders o ON o.id = r.order_id WHERE o.public_id = ? ORDER BY r.id
  `).all(publicId);
}

test('refunds: зарегистрированный покупатель оформляет возврат, администратор одобряет — деньги возвращены', async () => {
  const env = await createTestEnv();
  try {
    const buyer = new Agent(env);
    const email = 'buyer-refund@zombieshop.test';
    await registerUser(buyer, { email, name: 'Покупатель Возвратов' });
    const order = await paidOrderForUser(env, buyer, email);
    const orderRow = getOrderRow(env, order.publicId);

    const page = await buyer.get(`/order/${order.publicId}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Оформить возврат|Возврат/);
    const csrf = page.text.match(/<meta name="csrf-token" content="([^"]+)">/)[1];
    const requested = await buyer.post(`/order/${order.publicId}/return`, {
      _csrf: csrf,
      reason: 'Товар не подошёл',
      comment: 'Ключ не активировался',
    });
    assert.equal(requested.status, 302);

    const returns = returnsFor(env, order.publicId);
    assert.equal(returns.length, 1);
    assert.equal(returns[0].status, 'pending');
    assert.equal(returns[0].reason, 'Товар не подошёл');
    assert.equal(requestsStatus(env, order.publicId), 'refund_pending');

    const statusWhilePending = await fetchOrderStatus(buyer, order);
    assert.equal(statusWhilePending.status, 'refund_pending');

    const admin = new Agent(env);
    await loginAdmin(admin);
    const returnsPage = await admin.get('/admin/returns?status=pending');
    assert.equal(returnsPage.status, 200);
    assert.ok(returnsPage.text.includes('Товар не подошёл'));
    assert.ok(returnsPage.text.includes(order.publicId));

    const adminCsrf = returnsPage.text.match(/<meta name="csrf-token" content="([^"]+)">/)[1];
    const approved = await admin.post(`/admin/returns/${returns[0].id}/approve`, {
      _csrf: adminCsrf,
      adminComment: 'Возврат согласован',
    });
    assert.equal(approved.status, 302);

    const afterApprove = returnsFor(env, order.publicId)[0];
    assert.equal(afterApprove.status, 'approved');
    assert.equal(afterApprove.admin_comment, 'Возврат согласован');
    const refunds = refundsFor(env, order.publicId);
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].status, 'succeeded');
    assert.equal(refunds[0].amount_kopecks, orderRow.total_kopecks);
    assert.equal(refunds[0].payment_id, env.rt.db.prepare('SELECT id FROM payments WHERE order_id = ?').get(orderRow.id).id);
    assert.match(refunds[0].gateway_refund_id, /^ref_/);
    assert.equal(requestsStatus(env, order.publicId), 'refunded');

    const finalStatus = await fetchOrderStatus(buyer, order);
    assert.equal(finalStatus.status, 'refunded');
    const finalPage = await buyer.get(`/order/${order.publicId}`);
    assert.equal(finalPage.status, 200);
    assert.match(finalPage.text, /Возврат выполнен|Возвращён/);

    const gatewayRefund = await fetch(`${env.gatewayUrl}/api/refunds/${refunds[0].gateway_refund_id}`, {
      headers: { 'X-Api-Key': 'zshop_emulator_key' },
    }).then((r) => r.json());
    assert.equal(gatewayRefund.status, 'succeeded');
    assert.equal(gatewayRefund.amount.value, (orderRow.total_kopecks / 100).toFixed(2));

    const refundEvent = await waitFor(() => env.rt.db.prepare("SELECT * FROM webhook_events WHERE gateway_refund_id = ? AND type = 'refund.succeeded'").get(refunds[0].gateway_refund_id), { label: 'refund webhook' });
    assert.equal(refundEvent.status, 'processed');
    assert.equal(refundEvent.result, 'already_succeeded');
    assert.equal(refundsFor(env, order.publicId).length, 1);
    assert.equal(requestsStatus(env, order.publicId), 'refunded');
    assert.equal(Number(env.rt.db.prepare("SELECT COUNT(*) AS c FROM return_requests WHERE order_id = ? AND status = 'pending'").get(orderRow.id).c), 0);
  } finally {
    await env.close();
  }
});

test('refunds: отклонение заявки возвращает заказ в статус «Оплачен» и не создаёт возврат', async () => {
  const env = await createTestEnv();
  try {
    const buyer = new Agent(env);
    const email = 'buyer-reject@zombieshop.test';
    await registerUser(buyer, { email });
    const order = await paidOrderForUser(env, buyer, email);
    const csrf = await buyer.csrf(`/order/${order.publicId}`);
    await buyer.post(`/order/${order.publicId}/return`, { _csrf: csrf, reason: 'Передумал', comment: '' });
    const request = returnsFor(env, order.publicId)[0];
    assert.equal(request.status, 'pending');

    const admin = new Agent(env);
    await loginAdmin(admin);
    const adminCsrf = await admin.csrf('/admin/returns');
    const rejected = await admin.post(`/admin/returns/${request.id}/reject`, { _csrf: adminCsrf, adminComment: 'Ключ уже активирован' });
    assert.equal(rejected.status, 302);

    const after = returnsFor(env, order.publicId)[0];
    assert.equal(after.status, 'rejected');
    assert.equal(after.admin_comment, 'Ключ уже активирован');
    assert.equal(after.refund_id, null);
    assert.equal(refundsFor(env, order.publicId).length, 0);
    assert.equal(requestsStatus(env, order.publicId), 'paid');
    const status = await fetchOrderStatus(buyer, order);
    assert.equal(status.status, 'paid');
    assert.equal(status.keys.length, 1);
  } finally {
    await env.close();
  }
});

test('refunds: повторная заявка и заявка на неоплаченный заказ отклоняются', async () => {
  const env = await createTestEnv();
  try {
    const buyer = new Agent(env);
    const email = 'buyer-dup@zombieshop.test';
    await registerUser(buyer, { email });

    const unpaidOrder = await createGuestOrder(buyer, { email });
    const csrfUnpaid = await buyer.csrf(`/order/${unpaidOrder.publicId}`);
    await buyer.post(`/order/${unpaidOrder.publicId}/return`, { _csrf: csrfUnpaid, reason: 'Авансом' });
    assert.equal(returnsFor(env, unpaidOrder.publicId).length, 0);
    assert.equal(getOrderRow(env, unpaidOrder.publicId).status, 'awaiting_payment');

    const order = await paidOrderForUser(env, buyer, email);
    const csrf = await buyer.csrf(`/order/${order.publicId}`);
    await buyer.post(`/order/${order.publicId}/return`, { _csrf: csrf, reason: 'Первая заявка' });
    await buyer.post(`/order/${order.publicId}/return`, { _csrf: csrf, reason: 'Вторая заявка' });
    const returns = returnsFor(env, order.publicId);
    assert.equal(returns.length, 1);
    assert.equal(returns[0].reason, 'Первая заявка');

    const admin = new Agent(env);
    await loginAdmin(admin);
    const csrfAdmin = await admin.csrf('/admin/returns');
    const orderAmount = getOrderRow(env, order.publicId).total_kopecks;
    const approved = await admin.post(`/admin/returns/${returns[0].id}/approve`, { _csrf: csrfAdmin });
    assert.equal(approved.status, 302);
    assert.equal(refundsFor(env, order.publicId).length, 1);

    const again = await admin.post(`/admin/returns/${returns[0].id}/approve`, { _csrf: csrfAdmin });
    assert.equal(again.status, 302);
    assert.equal(refundsFor(env, order.publicId).length, 1, 'повторное одобрение не должно создавать второй возврат');
    assert.equal(refundsFor(env, order.publicId)[0].amount_kopecks, orderAmount);
  } finally {
    await env.close();
  }
});

test('refunds: чужой пользователь и аноним не могут оформить возврат', async () => {
  const env = await createTestEnv();
  try {
    const buyer = new Agent(env);
    const email = 'buyer-owner@zombieshop.test';
    await registerUser(buyer, { email });
    const order = await paidOrderForUser(env, buyer, email);

    const stranger = new Agent(env);
    await registerUser(stranger, { email: 'stranger@zombieshop.test' });
    const strangerCsrf = await stranger.csrf('/');
    const forbidden = await stranger.post(`/order/${order.publicId}/return`, { _csrf: strangerCsrf, reason: 'Хочу чужое' });
    assert.equal(forbidden.status, 403);
    assert.equal(returnsFor(env, order.publicId).length, 0);
    assert.equal(getOrderRow(env, order.publicId).status, 'paid');

    const anonymous = new Agent(env);
    const anonymousCsrf = await anonymous.csrf('/');
    const denied = await anonymous.post(`/order/${order.publicId}/return`, { _csrf: anonymousCsrf, reason: 'Без входа' });
    assert.equal(denied.status, 302);
    assert.match(denied.location, /^\/login/);
    assert.equal(returnsFor(env, order.publicId).length, 0);
  } finally {
    await env.close();
  }
});

test('refunds: администратор оформляет возврат напрямую из карточки заказа', async () => {
  const env = await createTestEnv();
  try {
    const guest = new Agent(env);
    const order = await createGuestOrder(guest);
    await payOrder(env, guest, order, CARDS.success);
    await waitFor(async () => (await fetchOrderStatus(guest, order)).status === 'paid', { label: 'order paid' });
    const orderRow = getOrderRow(env, order.publicId);

    const admin = new Agent(env);
    await loginAdmin(admin);
    const orderAdminPage = await admin.get(`/admin/orders/${orderRow.id}`);
    assert.equal(orderAdminPage.status, 200);
    const csrf = orderAdminPage.text.match(/<meta name="csrf-token" content="([^"]+)">/)[1];
    const refund = await admin.post(`/admin/orders/${orderRow.id}/refund`, { _csrf: csrf, reason: 'Жалоба клиента' });
    assert.equal(refund.status, 302);

    assert.equal(requestsStatus(env, order.publicId), 'refunded');
    const refunds = refundsFor(env, order.publicId);
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].status, 'succeeded');
    assert.equal(refunds[0].amount_kopecks, orderRow.total_kopecks);
    assert.match(refunds[0].reason, /Жалоба клиента/);

    const repeated = await admin.post(`/admin/orders/${orderRow.id}/refund`, { _csrf: csrf, reason: 'Ещё раз' });
    assert.equal(repeated.status, 302);
    assert.equal(refundsFor(env, order.publicId).length, 1);

    const paidAgain = await startPayment(guest, order);
    assert.equal(paidAgain, order.path, 'оплаченный и возвращённый заказ нельзя оплатить повторно');
    const paymentCount = env.rt.db.prepare('SELECT COUNT(*) AS c FROM payments WHERE order_id = ?').get(orderRow.id).c;
    assert.equal(Number(paymentCount), 1);
  } finally {
    await env.close();
  }
});

test('refunds: действия администратора без входа недоступны, статус заявки не меняется', async () => {
  const env = await createTestEnv();
  try {
    const buyer = new Agent(env);
    const email = 'buyer-anon-admin@zombieshop.test';
    await registerUser(buyer, { email });
    const order = await paidOrderForUser(env, buyer, email);
    const csrf = await buyer.csrf(`/order/${order.publicId}`);
    await buyer.post(`/order/${order.publicId}/return`, { _csrf: csrf, reason: 'Тест' });
    const request = returnsFor(env, order.publicId)[0];

    const anonymous = new Agent(env);
    const anonCsrf = await anonymous.csrf('/admin/login');
    const attempt = await anonymous.post(`/admin/returns/${request.id}/approve`, { _csrf: anonCsrf });
    assert.equal(attempt.status, 302);
    assert.match(attempt.location, /^\/admin\/login/);
    assert.equal(returnsFor(env, order.publicId)[0].status, 'pending');
    assert.equal(refundsFor(env, order.publicId).length, 0);

    const wrongPassword = new Agent(env);
    const loginCsrf = await wrongPassword.csrf('/admin/login');
    const denied = await wrongPassword.post('/admin/login', { _csrf: loginCsrf, password: 'wrong-password' });
    assert.equal(denied.status, 401);
    const after = await wrongPassword.post(`/admin/returns/${request.id}/approve`, { _csrf: loginCsrf });
    assert.equal(after.status, 302);
    assert.match(after.location, /^\/admin\/login/);
    assert.equal(returnsFor(env, order.publicId)[0].status, 'pending');
  } finally {
    await env.close();
  }
});

function requestsStatus(env, publicId) {
  return getOrderRow(env, publicId).status;
}

// sleep импортируется для единообразия ожиданий в долгих сценариях
void sleep;
