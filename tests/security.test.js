import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTestStack, newAgent, csrfFor, registerUser, createPaidGuestOrder,
  addToCart, placeOrder, startPayment, signWebhookPayload
} from './helpers.js';

function db(stack) {
  return stack.services.db;
}

async function sendWebhook(stack, payload, { secret, timestamp } = {}) {
  const raw = JSON.stringify(payload);
  const sig = signWebhookPayload(secret ?? stack.config.zombiePay.webhookSecret, raw, timestamp);
  const res = await fetch(`${stack.shopBase}/api/webhooks/zombiepay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...sig },
    body: raw
  });
  return { status: res.status, body: await res.json() };
}

test('CSRF protection rejects missing, invalid and foreign tokens', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');

  const noToken = await agent.post('/api/cart/items').send({ variantId: 1, quantity: 1 });
  assert.equal(noToken.status, 403);
  assert.equal(noToken.body.error.code, 'CSRF_INVALID');

  const badToken = await agent.post('/api/cart/items').set('X-CSRF-Token', 'definitely-wrong').send({ variantId: 1, quantity: 1 });
  assert.equal(badToken.status, 403);
  assert.equal(badToken.body.error.code, 'CSRF_INVALID');

  const otherAgent = newAgent(stack.app);
  const foreignCsrf = await csrfFor(otherAgent, '/cart');
  assert.notEqual(foreignCsrf, csrf);
  const foreign = await agent.post('/api/cart/items').set('X-CSRF-Token', foreignCsrf).send({ variantId: 1, quantity: 1 });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.error.code, 'CSRF_INVALID');

  const noTokenPatch = await agent.patch('/api/cart/items/1').send({ quantity: 2 });
  assert.equal(noTokenPatch.status, 403);

  const noTokenDelete = await agent.delete('/api/cart');
  assert.equal(noTokenDelete.status, 403);

  const formNoToken = await agent.post('/support/chats').type('form').send({ message: 'Привет', subject: 'Тема' });
  assert.equal(formNoToken.status, 403);
  assert.match(formNoToken.text, /CSRF|подтвержд/i);

  const cartApi = await agent.get('/api/cart');
  assert.equal(cartApi.status, 200);

  const valid = await agent.post('/api/cart/items').set('X-CSRF-Token', csrf).send({ variantId: 1, quantity: 1 });
  assert.equal(valid.status, 200);
});

test('admin area requires authentication and admin role', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());

  const guest = newAgent(stack.app);
  const anon = await guest.get('/admin');
  assert.equal(anon.status, 302);
  assert.match(anon.headers.location, /^\/login/);

  const anonApi = await guest.get('/admin/products').set('Accept', 'application/json');
  assert.ok([302, 401].includes(anonApi.status));

  const userAgent = newAgent(stack.app);
  const user = await registerUser(userAgent, { name: 'Regular', password: 'Passw0rd123' });
  const forbidden = await userAgent.get('/admin');
  assert.equal(forbidden.status, 403);
  assert.doesNotMatch(forbidden.text, /admin-nav|Админ-панель/);

  for (const path of ['/admin/orders', '/admin/users', '/admin/webhooks', '/admin/inventory']) {
    assert.equal((await userAgent.get(path)).status, 403, `GET ${path} as user`);
  }

  const postNoCsrf = await userAgent.post('/admin/products/1/toggle').type('form').send({});
  assert.equal(postNoCsrf.status, 403);

  const postWithCsrf = await userAgent.post('/admin/products/1/toggle').type('form').send({ _csrf: user.csrf });
  assert.equal(postWithCsrf.status, 403);
  assert.equal(db(stack).prepare('SELECT is_active FROM products WHERE id = 1').get().is_active, 1);
});

test('users cannot access orders belonging to another account', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  const buyerAgent = newAgent(stack.app);
  const buyer = await registerUser(buyerAgent, { name: 'Buyer', password: 'Passw0rd123' });
  const { publicId } = await createPaidGuestOrder(stack, buyerAgent, buyer.csrf, { scenario: 'success' });

  const otherAgent = newAgent(stack.app);
  await registerUser(otherAgent, { name: 'Intruder', password: 'Passw0rd123' });

  const page = await otherAgent.get(`/order/${publicId}`);
  assert.equal(page.status, 404);

  const csrfOther = await csrfFor(otherAgent, '/');
  const status = await otherAgent.get(`/api/orders/${publicId}/status`);
  assert.equal(status.status, 404);

  const refund = await otherAgent.post(`/api/orders/${publicId}/refund`).set('X-CSRF-Token', csrfOther).send({ reasonCode: 'other' });
  assert.equal(refund.status, 404);

  const pay = await otherAgent.post(`/api/orders/${publicId}/pay`).set('X-CSRF-Token', csrfOther).send({});
  assert.equal(pay.status, 404);

  const ownerPage = await buyerAgent.get(`/order/${publicId}`);
  assert.equal(ownerPage.status, 200);
});

test('guest orders are reachable only via their unguessable public link', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'guest@example.com', customerName: 'Guest' });
  const publicId = created.order.public_id;
  assert.ok(publicId.length >= 20);

  const other = newAgent(stack.app);
  const wrong = await other.get('/order/AAAAAAAAAAAAAAAAAAAAAA');
  assert.equal(wrong.status, 404);

  const linked = await other.get(`/order/${publicId}`);
  assert.equal(linked.status, 200);

  const status = await other.get(`/api/orders/${publicId}/status`);
  assert.equal(status.status, 200);
  assert.equal(status.body.public_id, undefined);
  assert.equal(status.body.order_status, 'created');
});

test('webhook signature validation rejects invalid, missing and stale signatures with 401', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'sig@example.com', customerName: 'Sig' });
  await startPayment(agent, csrf, created.order.public_id);

  const payload = { id: 'evt_sig_test', type: 'payment.succeeded', data: { payment: { id: 'pay_x', status: 'succeeded' } } };

  const wrongSecret = await sendWebhook(stack, payload, { secret: 'wrong-secret' });
  assert.equal(wrongSecret.status, 401);
  assert.equal(wrongSecret.body.status, 'invalid_signature');

  const raw = JSON.stringify(payload);
  const missing = await fetch(`${stack.shopBase}/api/webhooks/zombiepay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw
  });
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).status, 'invalid_signature');

  const stale = await sendWebhook(stack, payload, { timestamp: String(Math.floor(Date.now() / 1000) - 3600) });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.status, 'invalid_signature');

  const events = db(stack).prepare('SELECT * FROM webhook_events ORDER BY id').all();
  assert.equal(events.length, 3);
  assert.ok(events.every((e) => e.result === 'invalid_signature' && e.signature_valid === 0));

  const order = db(stack).prepare('SELECT id, status FROM orders WHERE public_id = ?').get(created.order.public_id);
  assert.equal(order.status, 'pending');
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(order.id).c, 0);
});

test('webhook amount mismatch is rejected with 400 and does not change the order', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'mismatch@example.com', customerName: 'Mismatch' });
  const publicId = created.order.public_id;
  const pay = await startPayment(agent, csrf, publicId);

  const order = db(stack).prepare('SELECT * FROM orders WHERE public_id = ?').get(publicId);
  const payment = db(stack).prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC').get(order.id);
  assert.ok(payment.provider_payment_id);
  db(stack).prepare('UPDATE payments SET amount = amount - 100 WHERE id = ?').run(payment.id);

  const token = pay.confirmation_url.split('/checkout/')[1];
  const gwPay = await fetch(`${stack.gwBase}/checkout/${token}/pay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario: 'success' })
  });
  assert.equal(gwPay.status, 200);

  const payload = {
    id: 'evt_mismatch_test',
    type: 'payment.succeeded',
    data: { payment: { id: payment.provider_payment_id, order_number: order.order_number, amount: payment.amount - 100, currency: 'RUB', status: 'succeeded' } }
  };
  const forged = await sendWebhook(stack, payload);
  assert.equal(forged.status, 400);
  assert.equal(forged.body.status, 'rejected');
  assert.equal(forged.body.message, 'Сумма платежа не совпадает с суммой заказа');

  const after = db(stack).prepare('SELECT status FROM orders WHERE id = ?').get(order.id);
  assert.ok(['created', 'pending'].includes(after.status), `order must not be paid, got ${after.status}`);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(order.id).c, 0);
});

test('login is not vulnerable to SQL injection and blocks open redirects', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const { email, password } = await registerUser(agent, { name: 'Normal', password: 'Passw0rd123' });

  const attempt = async (body) => {
    const fresh = newAgent(stack.app);
    const csrf = await csrfFor(fresh, '/login');
    const res = await fresh.post('/login').type('form').send({ _csrf: csrf, ...body });
    return { fresh, res };
  };

  const injection = await attempt({ email: "' OR 1=1 --", password: 'anything123' });
  assert.equal(injection.res.status, 401);
  assert.equal((await injection.fresh.get('/account')).status, 302);

  const openRedirect = await attempt({ email, password, next: '//evil.example/phish' });
  assert.equal(openRedirect.res.status, 302);
  assert.equal(openRedirect.res.headers.location, '/account');

  const backslashRedirect = await attempt({ email, password, next: '/\\evil.example' });
  assert.equal(backslashRedirect.res.status, 302);
  assert.equal(backslashRedirect.res.headers.location, '/account');

  const internalNext = await attempt({ email, password, next: '/account/orders' });
  assert.equal(internalNext.res.status, 302);
  assert.equal(internalNext.res.headers.location, '/account/orders');

  const javascriptNext = await attempt({ email, password, next: 'javascript:alert(1)' });
  assert.equal(javascriptNext.res.status, 302);
  assert.equal(javascriptNext.res.headers.location, '/account');
});

test('session cookies are HttpOnly and SameSite=Lax', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const res = await agent.get('/');
  const cookies = res.headers['set-cookie'] || [];
  const sessionCookie = cookies.find((c) => c.startsWith('zmb_sid='));
  assert.ok(sessionCookie, 'zmb_sid cookie must be set');
  assert.match(sessionCookie, /HttpOnly/i);
  assert.match(sessionCookie, /SameSite=Lax/i);
  assert.match(sessionCookie, /Path=\//i);

  const page = res.text;
  assert.doesNotMatch(page, /localStorage\.setItem\(['"]token/i);
  assert.doesNotMatch(page, /ZOMBIEPAY_(API|WEBHOOK)_SECRET/);
  assert.doesNotMatch(page, /SESSION_SECRET/);
});

test('support chat messages are HTML-escaped (stored XSS protection)', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/support');
  const malicious = '<script>window.__xss = 1</script><img src=x onerror=alert(1)>';
  const created = await agent.post('/support/chats').type('form').send({
    _csrf: csrf, subject: 'XSS <b>test</b>', message: malicious
  });
  assert.equal(created.status, 302);
  const chatId = Number(new URL(created.headers.location, 'http://localhost').searchParams.get('chat'));
  const page = await agent.get(`/support?chat=${chatId}`);
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes('<script>window.__xss = 1</script>'), 'raw script tag must not be rendered');
  assert.ok(!page.text.includes('<img src=x onerror=alert(1)>'), 'raw img tag must not be rendered');
  assert.ok(page.text.includes('&lt;script&gt;'), 'message must be HTML-escaped');
});

test('blocked user loses access and cannot log in again', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const user = await registerUser(agent, { name: 'Blocked', password: 'Passw0rd123' });
  const row = db(stack).prepare('SELECT id FROM users WHERE email = ?').get(user.email);
  stack.services.adminService.toggleUserBlock(null, row.id, true);

  assert.equal((await agent.get('/account')).status, 302);

  const fresh = newAgent(stack.app);
  const csrf = await csrfFor(fresh, '/login');
  const login = await fresh.post('/login').type('form').send({ _csrf: csrf, email: user.email, password: user.password });
  assert.ok([401, 403].includes(login.status));
  assert.equal((await fresh.get('/account')).status, 302);

  stack.services.adminService.toggleUserBlock(null, row.id, false);
  const retry = newAgent(stack.app);
  const csrf2 = await csrfFor(retry, '/login');
  const ok = await retry.post('/login').type('form').send({ _csrf: csrf2, email: user.email, password: user.password });
  assert.equal(ok.status, 302);
  assert.equal((await retry.get('/account')).status, 200);
});

test('health endpoint and unknown routes behave safely', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);

  const health = await fetch(`${stack.shopBase}/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.status, 'ok');

  const api404 = await agent.get('/api/unknown-endpoint');
  assert.equal(api404.status, 404);
  assert.equal(api404.body.error.code, 'NOT_FOUND');

  const postUnknown = await agent.post('/api/unknown-endpoint').set('X-CSRF-Token', await csrfFor(agent, '/')).send({});
  assert.equal(postUnknown.status, 404);

  const page404 = await agent.get('/definitely-not-here');
  assert.equal(page404.status, 404);
  assert.match(page404.headers['content-security-policy'], /default-src 'self'/);
  assert.doesNotMatch(page404.text, /at Object\.|node_modules|sqlite|stack/i);
});

test('malformed and oversized JSON bodies are rejected with clean errors', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);

  const malformed = await agent.post('/api/webhooks/zombiepay')
    .set('Content-Type', 'application/json')
    .send('{"type": "payment.succeeded",');
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.error.code, 'INVALID_JSON');
  assert.match(malformed.body.error.message, /Некорректный JSON/);

  const huge = JSON.stringify({ type: 'payment.succeeded', data: { payment: { id: 'x' }, blob: 'a'.repeat(1100000) } });
  const oversized = await agent.post('/api/webhooks/zombiepay')
    .set('Content-Type', 'application/json')
    .send(huge);
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.error.code, 'PAYLOAD_TOO_LARGE');
});
