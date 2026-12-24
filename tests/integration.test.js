import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createTestStack, newAgent, csrfFor, registerUser, loginUser, loginAdmin,
  addToCart, placeOrder, startPayment, payOrderScenario, waitFor,
  orderByPublicId, createPaidGuestOrder
} from './helpers.js';

function db(stack) {
  return stack.services.db;
}

test('public pages render with 200 and security headers', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);

  const home = await agent.get('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /ZombieShop/i);
  assert.match(home.text, /name="csrf-token"/);
  assert.match(home.text, /data-support-widget/);
  assert.ok(home.headers['content-security-policy'], 'CSP header must be present');
  assert.match(home.headers['content-security-policy'], /script-src 'self'/);
  assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.equal(home.headers['x-frame-options'], 'DENY');
  assert.ok(home.headers['referrer-policy']);

  const pages = [
    '/catalog', '/catalog?category=ai', '/catalog?q=chatgpt', '/catalog?sort=price_asc',
    '/favorites', '/cart', '/support', '/login', '/register'
  ];
  for (const path of pages) {
    const res = await agent.get(path);
    assert.equal(res.status, 200, `GET ${path}`);
    assert.ok(res.text.length > 500, `GET ${path} returned short body`);
  }

  const product = await agent.get('/product/chatgpt-plus');
  assert.equal(product.status, 200);
  assert.match(product.text, /ChatGPT Plus/i);
  assert.match(product.text, /\/images\/logos\/openai\.svg/);

  for (const [slug, logo] of [
    ['canva-pro', 'canva'], ['claude-pro', 'claude'], ['xbox-game-pass-ultimate', 'xbox'], ['capcut-pro', 'capcut']
  ]) {
    const card = await agent.get(`/product/${slug}`);
    assert.equal(card.status, 200, `GET /product/${slug}`);
    assert.match(card.text, new RegExp(`/images/logos/${logo}\\.svg`), `${slug} must use local ${logo} logo`);
  }
  assert.equal((await agent.get('/product/midjourney-standard')).status, 404);

  const robots = await agent.get('/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.text, /User-agent/);

  const sitemap = await agent.get('/sitemap.xml');
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers['content-type'], /xml/);
  assert.match(sitemap.text, /<urlset/);
  assert.match(sitemap.text, /\/product\/chatgpt-plus/);

  assert.equal((await agent.get('/nonexistent-page-xyz')).status, 404);
  assert.equal((await agent.get('/product/no-such-product')).status, 404);
  assert.equal((await agent.get('/docs')).status, 404);
  assert.equal((await agent.get('/docs/user-guide')).status, 404);
  assert.equal((await agent.get('/order/not-a-real-order')).status, 404);
});

test('catalog search, filters and category pages', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);

  const search = await agent.get('/catalog?q=chatgpt');
  assert.equal(search.status, 200);
  assert.match(search.text, /ChatGPT Plus/i);

  const noMatch = await agent.get('/catalog?q=zzzz-no-such-item');
  assert.equal(noMatch.status, 200);

  const sorted = await agent.get('/catalog?sort=price_asc');
  assert.equal(sorted.status, 200);
  const sortedDesc = await agent.get('/catalog?sort=price_desc');
  assert.equal(sortedDesc.status, 200);
  assert.notEqual(sorted.text, sortedDesc.text);

  const productCount = db(stack).prepare('SELECT COUNT(*) AS c FROM products').get().c;
  assert.equal(productCount, 19);
  assert.equal(db(stack).prepare("SELECT COUNT(*) AS c FROM products WHERE slug = 'midjourney-standard'").get().c, 0);

  const cats = db(stack).prepare('SELECT slug FROM categories ORDER BY id').all();
  assert.ok(cats.length >= 5);
  for (const cat of cats) {
    const res = await agent.get(`/catalog?category=${encodeURIComponent(cat.slug)}`);
    assert.equal(res.status, 200, `category ${cat.slug}`);
  }
});

test('cart API: add, update, promo, remove and clear', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');

  const empty = await agent.get('/api/cart');
  assert.equal(empty.status, 200);
  assert.equal(empty.body.cart.items.length, 0);

  const added = await addToCart(agent, csrf, 1, 1);
  assert.equal(added.cart.items.length, 1);
  const itemId = added.cart.items[0].id;
  assert.ok(added.cart.subtotal > 0);

  const quantity = await agent.patch(`/api/cart/items/${itemId}`).set('X-CSRF-Token', csrf).send({ quantity: 3 });
  assert.equal(quantity.status, 200);
  assert.equal(quantity.body.cart.items[0].quantity, 3);
  assert.equal(quantity.body.cart.items.length, 1);

  const promo = await agent.post('/api/cart/promo').set('X-CSRF-Token', csrf).send({ code: 'BRAINS10' });
  assert.equal(promo.status, 200);
  assert.equal(promo.body.promo.code, 'BRAINS10');
  assert.ok(promo.body.cart.discount > 0);
  assert.equal(promo.body.cart.total, promo.body.cart.subtotal - promo.body.cart.discount);

  const badPromo = await agent.post('/api/cart/promo').set('X-CSRF-Token', csrf).send({ code: 'NOPE123' });
  assert.equal(badPromo.status, 400);

  const removePromo = await agent.delete('/api/cart/promo').set('X-CSRF-Token', csrf);
  assert.equal(removePromo.status, 200);
  assert.equal(removePromo.body.cart.discount, 0);

  const cartPage = await agent.get('/cart');
  assert.equal(cartPage.status, 200);

  const checkout = await agent.get('/checkout');
  assert.equal(checkout.status, 200);
  assert.match(checkout.text, /checkout/i);

  const removed = await agent.delete(`/api/cart/items/${itemId}`).set('X-CSRF-Token', csrf);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.cart.items.length, 0);

  const redirectCheckout = await agent.get('/checkout');
  assert.equal(redirectCheckout.status, 302);
  assert.equal(redirectCheckout.headers.location, '/cart');

  const invalidVariant = await agent.post('/api/cart/items').set('X-CSRF-Token', csrf).send({ variantId: 999999, quantity: 1 });
  assert.equal(invalidVariant.status, 404);

  await addToCart(agent, csrf, 1, 1);
  const cleared = await agent.delete('/api/cart').set('X-CSRF-Token', csrf);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.cart.items.length, 0);
});

test('guest checkout with promo code and successful payment fulfills order', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');

  await addToCart(agent, csrf, 1, 1);
  const promo = await agent.post('/api/cart/promo').set('X-CSRF-Token', csrf).send({ code: 'BRAINS10' });
  assert.equal(promo.status, 200);
  const expectedTotal = promo.body.cart.total;
  assert.ok(promo.body.cart.discount > 0);

  const key = crypto.randomUUID();
  const createRes = await agent.post('/api/orders')
    .set('X-CSRF-Token', csrf)
    .set('Idempotency-Key', key)
    .send({ email: 'guest@example.com', customerName: 'Гость', promoCode: 'BRAINS10' });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.body.order.total, expectedTotal);
  assert.equal(createRes.body.order.status, 'created');
  const publicId = createRes.body.order.public_id;
  assert.match(publicId, /^[A-Za-z0-9_-]+$/);

  const replay = await agent.post('/api/orders')
    .set('X-CSRF-Token', csrf)
    .set('Idempotency-Key', key)
    .send({ email: 'guest@example.com', customerName: 'Гость', promoCode: 'BRAINS10' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.reused, true);
  assert.equal(replay.body.order.public_id, publicId);

  const pay = await startPayment(agent, csrf, publicId);
  assert.ok(pay.confirmation_url.startsWith(`${stack.gwBase}/checkout/`));
  assert.equal(pay.confirmation_url, pay.redirect_url);

  const pendingStatus = await agent.get(`/api/orders/${publicId}/status`);
  assert.equal(pendingStatus.status, 200);
  assert.equal(pendingStatus.body.order_status, 'pending');
  assert.equal(pendingStatus.body.paid, false);

  const gw = await payOrderScenario(stack, agent, csrf, publicId, 'success');
  assert.equal(gw.body.status, 'succeeded');

  const order = await waitFor(() => {
    const row = orderByPublicId(stack, publicId);
    return row && row.status === 'fulfilled' ? row : null;
  }, { label: 'order fulfilled' });
  assert.ok(order.paid_at);

  const status = await agent.get(`/api/orders/${publicId}/status`);
  assert.equal(status.body.order_status, 'fulfilled');
  assert.equal(status.body.payment_status, 'succeeded');
  assert.equal(status.body.paid, true);

  const orderPage = await agent.get(`/order/${publicId}`);
  assert.equal(orderPage.status, 200);
  assert.match(orderPage.text, /ZMB-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/);
  assert.match(orderPage.text, /Войти и оценить/);
  assert.equal((await agent.get(`/order/${publicId}`)).status, 200);

  const deliveries = db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(order.id).c;
  assert.equal(deliveries, 1);
  const usage = db(stack).prepare('SELECT COUNT(*) AS c FROM promo_usages WHERE order_id = ?').get(order.id).c;
  assert.equal(usage, 1);

  const paidAgain = await agent.post(`/api/orders/${publicId}/pay`).set('X-CSRF-Token', csrf).send({});
  assert.equal(paidAgain.status, 200);
  assert.equal(paidAgain.body.already_paid, true);

  const webhooks = db(stack).prepare('SELECT * FROM webhook_events ORDER BY id').all();
  assert.equal(webhooks.length, 1);
  assert.equal(webhooks[0].result, 'processed');
  assert.equal(webhooks[0].signature_valid, 1);
});

test('declined payment fails order and retry succeeds', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'retry@example.com', customerName: 'Retry' });
  const publicId = created.order.public_id;

  const declined = await payOrderScenario(stack, agent, csrf, publicId, 'declined');
  assert.equal(declined.body.status, 'failed');

  const failed = await waitFor(() => {
    const row = orderByPublicId(stack, publicId);
    return row && row.status === 'failed' ? row : null;
  }, { label: 'order failed after decline' });
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(failed.id).c, 0);

  const status = await agent.get(`/api/orders/${publicId}/status`);
  assert.equal(status.body.payment_status, 'failed');

  const orderPage = await agent.get(`/order/${publicId}`);
  assert.equal(orderPage.status, 200);
  assert.doesNotMatch(orderPage.text, /ZMB-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/);

  const retry = await payOrderScenario(stack, agent, csrf, publicId, 'success');
  assert.equal(retry.body.status, 'succeeded');
  await waitFor(() => {
    const row = orderByPublicId(stack, publicId);
    return row && row.status === 'fulfilled' ? row : null;
  }, { label: 'order fulfilled after retry' });

  const payments = db(stack).prepare('SELECT status FROM payments WHERE order_id = ? ORDER BY id').all(failed.id).map((p) => p.status);
  assert.deepEqual(payments, ['failed', 'succeeded']);
  const deliveries = db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(failed.id).c;
  assert.equal(deliveries, 1);
});

test('cancelled and expired scenarios update order status without delivery', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());

  for (const scenario of ['cancelled', 'expired']) {
    const agent = newAgent(stack.app);
    const csrf = await csrfFor(agent, '/cart');
    await addToCart(agent, csrf, 1, 1);
    const created = await placeOrder(agent, csrf, { email: `${scenario}@example.com`, customerName: 'Test' });
    const publicId = created.order.public_id;
    const result = await payOrderScenario(stack, agent, csrf, publicId, scenario);
    assert.equal(result.body.status, scenario);
    const order = await waitFor(() => {
      const row = orderByPublicId(stack, publicId);
      return row && row.status === scenario ? row : null;
    }, { label: `order ${scenario}` });
    assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(order.id).c, 0);
    const payAgain = await agent.post(`/api/orders/${publicId}/pay`).set('X-CSRF-Token', csrf).send({});
    if (scenario === 'expired') {
      assert.equal(payAgain.status, 409);
      assert.equal(payAgain.body.error.code, 'ORDER_NOT_PAYABLE');
    } else {
      assert.equal(payAgain.status, 200);
      assert.equal(payAgain.body.payment_status, 'pending');
      assert.equal(orderByPublicId(stack, publicId).status, 'pending');
    }
  }
});

test('pending order can be cancelled by the customer', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'cancel@example.com', customerName: 'Cancel' });
  const publicId = created.order.public_id;

  const pay = await startPayment(agent, csrf, publicId);
  assert.ok(pay.confirmation_url);

  const cancel = await agent.post(`/api/orders/${publicId}/cancel`).set('X-CSRF-Token', csrf).send({});
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'cancelled');

  const order = orderByPublicId(stack, publicId);
  assert.equal(order.status, 'cancelled');
  const payment = db(stack).prepare('SELECT status FROM payments WHERE order_id = ? ORDER BY id DESC').get(order.id);
  assert.equal(payment.status, 'cancelled');

  await waitFor(() => {
    const rows = db(stack).prepare("SELECT result FROM webhook_events WHERE event_id LIKE 'evt_%'").all();
    return rows.length === 1 && rows[0].result === 'processed' ? rows : null;
  }, { label: 'cancel webhook processed' });
});

test('delayed payment settles asynchronously and fulfills order', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'delayed@example.com', customerName: 'Delayed' });
  const publicId = created.order.public_id;

  const pay = await payOrderScenario(stack, agent, csrf, publicId, 'delayed');
  assert.equal(pay.body.status, 'processing');
  assert.equal(pay.body.pending, true);

  const soon = orderByPublicId(stack, publicId);
  assert.ok(['created', 'pending', 'processing'].includes(soon.status));
  assert.equal(soon.status, 'pending');
  const payAgain = await agent.post(`/api/orders/${publicId}/pay`).set('X-CSRF-Token', csrf).send({});
  assert.equal(payAgain.status, 200);
  assert.equal(payAgain.body.resumed, true);
  assert.match(payAgain.body.redirect_url, /\/checkout\//);

  await waitFor(() => {
    const row = orderByPublicId(stack, publicId);
    return row && row.status === 'fulfilled' ? row : null;
  }, { timeout: 8000, label: 'delayed order fulfilled' });
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(soon.id).c, 1);
});

test('duplicate_webhook scenario does not double-apply payment', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  const { publicId } = await createPaidGuestOrder(stack, agent, csrf, { scenario: 'duplicate_webhook' });
  const order = orderByPublicId(stack, publicId);
  assert.equal(order.status, 'fulfilled');

  await waitFor(() => {
    const rows = stack.gatewayApp.db.prepare('SELECT status FROM gateway_webhook_events').all();
    return rows.length === 2 && rows.every((r) => r.status === 'delivered') ? rows : null;
  }, { label: 'both duplicate webhooks delivered' });
  await new Promise((resolve) => setTimeout(resolve, 200));

  const shopEvents = db(stack).prepare('SELECT * FROM webhook_events ORDER BY id').all();
  assert.equal(shopEvents.length, 2);
  assert.deepEqual(shopEvents.map((e) => e.result).sort(), ['duplicate', 'processed']);
  assert.equal(shopEvents[0].event_id, shopEvents[1].event_id);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(order.id).c, 1);
  const history = db(stack).prepare("SELECT COUNT(*) AS c FROM order_history WHERE order_id = ? AND status = 'fulfilled'").get(order.id).c;
  assert.equal(history, 1);
});

test('retry_webhook scenario gets 401 on first attempt and succeeds on retry', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');

  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'retryhook@example.com', customerName: 'Retry Hook' });
  const publicId = created.order.public_id;
  await payOrderScenario(stack, agent, csrf, publicId, 'retry_webhook');

  const order = await waitFor(() => {
    const row = orderByPublicId(stack, publicId);
    return row && row.status === 'fulfilled' ? row : null;
  }, { timeout: 8000, label: 'order fulfilled after webhook retry' });

  const gatewayRows = stack.gatewayApp.db.prepare('SELECT * FROM gateway_webhook_events').all();
  assert.equal(gatewayRows.length, 1);
  assert.equal(gatewayRows[0].status, 'delivered');
  assert.equal(gatewayRows[0].attempts, 2);

  const shopEvents = db(stack).prepare('SELECT * FROM webhook_events ORDER BY id').all();
  assert.equal(shopEvents.length, 2);
  assert.equal(shopEvents[0].result, 'invalid_signature');
  assert.equal(shopEvents[0].signature_valid, 0);
  assert.equal(shopEvents[1].result, 'processed');
  assert.equal(shopEvents[1].event_id, gatewayRows[0].event_id);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM deliveries WHERE order_id = ?').get(order.id).c, 1);
});

test('registration, login, logout and account pages', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const email = `user_${Date.now()}@example.com`;
  const registered = await registerUser(agent, { name: 'Zombie Tester', email, password: 'Passw0rd123' });

  const account = await agent.get('/account');
  assert.equal(account.status, 200);
  assert.match(account.text, /Zombie Tester/);

  for (const path of ['/account/orders', '/account/keys', '/account/reviews', '/account/refunds']) {
    const res = await agent.get(path);
    assert.equal(res.status, 200, `GET ${path}`);
  }

  const logout = await agent.post('/logout').type('form').send({ _csrf: registered.csrf });
  assert.equal(logout.status, 302);
  const afterLogout = await agent.get('/account');
  assert.equal(afterLogout.status, 302);
  assert.match(afterLogout.headers.location, /^\/login/);

  const csrf = await csrfFor(agent, '/login');
  const wrong = await agent.post('/login').type('form').send({ _csrf: csrf, email, password: 'WrongPass123' });
  assert.equal(wrong.status, 401);
  assert.match(wrong.text, /Неверн|неверн/i);

  const login = await loginUser(agent, email, 'Passw0rd123');
  assert.ok(login.csrf);
  assert.equal((await agent.get('/account')).status, 200);

  const dupAgent = newAgent(stack.app);
  const dupCsrf = await csrfFor(dupAgent, '/register');
  const duplicate = await dupAgent.post('/register').type('form').send({
    _csrf: dupCsrf, name: 'Dup', email, password: 'Passw0rd123', confirmPassword: 'Passw0rd123', acceptTerms: 'on'
  });
  assert.equal(duplicate.status, 409);

  const weakAgent = newAgent(stack.app);
  const weakCsrf = await csrfFor(weakAgent, '/register');
  const weak = await weakAgent.post('/register').type('form').send({
    _csrf: weakCsrf, name: 'Weak', email: `weak_${Date.now()}@example.com`, password: 'short', confirmPassword: 'short', acceptTerms: 'on'
  });
  assert.equal(weak.status, 400);
});

test('logged-in purchase delivers keys to account and supports reviews', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const user = await registerUser(agent, { name: 'Reviewer', password: 'Passw0rd123' });

  const { publicId } = await createPaidGuestOrder(stack, agent, user.csrf, { variantId: 1, scenario: 'success' });
  const order = orderByPublicId(stack, publicId);
  assert.equal(order.status, 'fulfilled');
  assert.ok(order.user_id, 'order must belong to the logged-in user');

  const keysPage = await agent.get('/account/keys');
  assert.equal(keysPage.status, 200);
  const code = db(stack).prepare('SELECT key_code FROM deliveries WHERE order_id = ?').get(order.id).key_code;
  assert.ok(keysPage.text.includes(code), 'account keys page must show delivered code');

  const ordersPage = await agent.get('/account/orders');
  assert.ok(ordersPage.text.includes(order.order_number));

  const orderPage = await agent.get(`/order/${publicId}`);
  assert.ok(orderPage.text.includes(code));
  assert.match(orderPage.text, /Оцените покупку/);
  assert.match(orderPage.text, /name="rating"/);

  const reviewText = 'Отличная подписка, код пришёл сразу после оплаты.';
  let csrf = await csrfFor(agent, '/product/chatgpt-plus');
  const created = await agent.post('/product/chatgpt-plus/reviews')
    .type('form')
    .send({ _csrf: csrf, rating: '5', text: reviewText });
  assert.equal(created.status, 302);
  assert.equal(created.headers.location, '/product/chatgpt-plus#reviews');

  const review = db(stack).prepare('SELECT * FROM reviews WHERE user_id = ? AND product_id = 1').get(order.user_id);
  assert.ok(review, 'review must be created');
  assert.equal(review.rating, 5);
  assert.equal(review.status, 'published');

  const productPage = await agent.get('/product/chatgpt-plus');
  assert.ok(productPage.text.includes(reviewText));
  const reviewedOrderPage = await agent.get(`/order/${publicId}`);
  assert.match(reviewedOrderPage.text, /Вы уже оставили отзыв/);

  const duplicate = await agent.post('/product/chatgpt-plus/reviews')
    .type('form')
    .send({ _csrf: csrf, rating: '4', text: 'Ещё один отзыв на тот же товар.' });
  assert.equal(duplicate.status, 302);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM reviews WHERE user_id = ? AND product_id = 1').get(order.user_id).c, 1);

  const myReviews = await agent.get('/account/reviews');
  assert.ok(myReviews.text.includes(reviewText));

  csrf = await csrfFor(agent, '/account/reviews');
  const updatedText = 'Обновлённый отзыв: всё работает, рекомендую сервис.';
  const updated = await agent.post(`/account/reviews/${review.id}`).type('form').send({
    _csrf: csrf, _action: 'update', rating: '4', text: updatedText
  });
  assert.equal(updated.status, 302);
  const afterUpdate = db(stack).prepare('SELECT * FROM reviews WHERE id = ?').get(review.id);
  assert.equal(afterUpdate.rating, 4);
  assert.equal(afterUpdate.text, updatedText);

  const removed = await agent.post(`/account/reviews/${review.id}`).type('form').send({ _csrf: csrf, _action: 'delete' });
  assert.equal(removed.status, 302);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM reviews WHERE id = ?').get(review.id).c, 0);

  csrf = await csrfFor(agent, `/order/${publicId}`);
  const starsOnly = await agent.post('/product/chatgpt-plus/reviews').type('form').send({
    _csrf: csrf, rating: '3', text: '', returnTo: `/order/${publicId}`
  });
  assert.equal(starsOnly.status, 302);
  assert.equal(starsOnly.headers.location, `/order/${publicId}#reviews`);
  const starReview = db(stack).prepare('SELECT * FROM reviews WHERE user_id = ? AND product_id = 1').get(order.user_id);
  assert.ok(starReview, 'rating-only review must be created');
  assert.equal(starReview.rating, 3);
  assert.equal(starReview.text, '');
  assert.equal((await agent.get('/product/chatgpt-plus')).status, 200);
  const orderAfterStars = await agent.get(`/order/${publicId}`);
  assert.match(orderAfterStars.text, /Вы уже оставили отзыв/);

  const notBuyer = newAgent(stack.app);
  const buyer2 = await registerUser(notBuyer, { name: 'NoBuy', password: 'Passw0rd123' });
  const csrf2 = await csrfFor(notBuyer, '/product/chatgpt-plus');
  const noPurchase = await notBuyer.post('/product/chatgpt-plus/reviews').type('form').send({
    _csrf: csrf2, rating: '5', text: 'Пытаюсь оставить отзыв без покупки товара.'
  });
  assert.equal(noPurchase.status, 302);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM reviews WHERE user_id = ?').get(db(stack).prepare('SELECT id FROM users WHERE email = ?').get(buyer2.email).id).c, 0);
});

test('favorites toggle for guest and logged-in user', async (t) => {
  const stack = await createTestStack({ gateway: false });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/catalog');

  const on = await agent.post('/api/favorites/2').set('X-CSRF-Token', csrf).send({});
  assert.equal(on.status, 200);
  assert.equal(on.body.favorited, true);
  assert.ok(on.body.favoritesCount >= 1);

  const page = await agent.get('/favorites');
  assert.equal(page.status, 200);
  const product = db(stack).prepare('SELECT name FROM products WHERE id = 2').get();
  assert.ok(page.text.includes(product.name));

  const off = await agent.post('/api/favorites/2').set('X-CSRF-Token', csrf).send({});
  assert.equal(off.status, 200);
  assert.equal(off.body.favorited, false);

  const missing = await agent.post('/api/favorites/99999').set('X-CSRF-Token', csrf).send({});
  assert.equal(missing.status, 404);
});

test('refund request approved by admin returns money and marks order refunded', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  const { publicId } = await createPaidGuestOrder(stack, agent, csrf, { scenario: 'success' });
  const order = orderByPublicId(stack, publicId);

  const badReason = await agent.post(`/api/orders/${publicId}/refund`).set('X-CSRF-Token', csrf).send({ reasonCode: 'nonsense' });
  assert.equal(badReason.status, 400);

  const request = await agent.post(`/api/orders/${publicId}/refund`).set('X-CSRF-Token', csrf).send({
    reasonCode: 'not_activated', comment: 'Код не активируется'
  });
  assert.equal(request.status, 201);
  assert.equal(request.body.request.status, 'pending');
  const requestId = request.body.request.id;

  const orderPage = await agent.get(`/order/${publicId}`);
  assert.equal(orderPage.status, 200);

  const admin = newAgent(stack.app);
  const adminInfo = await loginAdmin(admin, stack.services);
  const refundsPage = await admin.get('/admin/refunds');
  assert.equal(refundsPage.status, 200);
  assert.match(refundsPage.text, /not_activated|Код не активируется| Возврат/i);

  const csrfAdmin = await csrfFor(admin, '/admin/refunds');
  const approve = await admin.post(`/admin/refunds/${requestId}/approve`).type('form').send({
    _csrf: csrfAdmin, adminComment: 'Одобрено в тесте'
  });
  assert.equal(approve.status, 302);

  const finalOrder = db(stack).prepare('SELECT status FROM orders WHERE id = ?').get(order.id);
  assert.equal(finalOrder.status, 'refunded');
  const reqRow = db(stack).prepare('SELECT * FROM refund_requests WHERE id = ?').get(requestId);
  assert.equal(reqRow.status, 'approved');
  assert.equal(reqRow.resolved_by, adminInfo.user.id);
  const refund = db(stack).prepare('SELECT * FROM refunds WHERE refund_request_id = ?').get(requestId);
  assert.equal(refund.status, 'succeeded');
  assert.equal(refund.amount, order.total);

  const gwRefunds = stack.gatewayApp.db.prepare('SELECT * FROM gateway_refunds').all();
  assert.equal(gwRefunds.length, 1);
  assert.equal(gwRefunds[0].status, 'succeeded');

  const secondRequest = await agent.post(`/api/orders/${publicId}/refund`).set('X-CSRF-Token', csrf).send({ reasonCode: 'other' });
  assert.equal(secondRequest.status, 409);
});

test('refund request can be rejected or fail at provider and be retried', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const admin = newAgent(stack.app);
  await loginAdmin(admin, stack.services);

  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  const { publicId } = await createPaidGuestOrder(stack, agent, csrf, { scenario: 'success' });
  const order = orderByPublicId(stack, publicId);
  const created = await agent.post(`/api/orders/${publicId}/refund`).set('X-CSRF-Token', csrf).send({ reasonCode: 'other', comment: 'Передумал' });
  assert.equal(created.status, 201);
  const requestId = created.body.request.id;

  let adminCsrf = await csrfFor(admin, '/admin/refunds');
  const reject = await admin.post(`/admin/refunds/${requestId}/reject`).type('form').send({ _csrf: adminCsrf, adminComment: 'Причина не подходит' });
  assert.equal(reject.status, 302);
  assert.equal(db(stack).prepare('SELECT status FROM refund_requests WHERE id = ?').get(requestId).status, 'rejected');
  assert.equal(db(stack).prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'fulfilled');

  const created2 = await agent.post(`/api/orders/${publicId}/refund`).set('X-CSRF-Token', csrf).send({ reasonCode: 'technical_issue', comment: 'Не работает' });
  assert.equal(created2.status, 201);
  const requestId2 = created2.body.request.id;

  adminCsrf = await csrfFor(admin, '/admin/refunds');
  const failApprove = await admin.post(`/admin/refunds/${requestId2}/approve`).type('form').send({
    _csrf: adminCsrf, adminComment: 'Пробуем вернуть', simulateFailure: '1'
  });
  assert.equal(failApprove.status, 302);
  assert.equal(db(stack).prepare('SELECT status FROM refund_requests WHERE id = ?').get(requestId2).status, 'pending');
  assert.equal(db(stack).prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'refund_pending');
  const failedRefund = db(stack).prepare('SELECT * FROM refunds WHERE refund_request_id = ? ORDER BY id DESC').get(requestId2);
  assert.equal(failedRefund.status, 'failed');
  assert.match(failedRefund.error_message, /отклонил возврат/i);

  adminCsrf = await csrfFor(admin, '/admin/refunds');
  const successApprove = await admin.post(`/admin/refunds/${requestId2}/approve`).type('form').send({
    _csrf: adminCsrf, adminComment: 'Повторная попытка'
  });
  assert.equal(successApprove.status, 302);
  assert.equal(db(stack).prepare('SELECT status FROM refund_requests WHERE id = ?').get(requestId2).status, 'approved');
  assert.equal(db(stack).prepare('SELECT status FROM orders WHERE id = ?').get(order.id).status, 'refunded');
  const refunds = db(stack).prepare('SELECT status FROM refunds WHERE refund_request_id = ? ORDER BY id').all(requestId2).map((r) => r.status);
  assert.deepEqual(refunds, ['failed', 'succeeded']);
});

test('support chat: guest creates chat, admin replies, guest reads and chat closes', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const guest = newAgent(stack.app);
  let csrf = await csrfFor(guest, '/support');
  const created = await guest.post('/support/chats').type('form').send({
    _csrf: csrf, subject: 'Не приходит код', message: 'Оплатил заказ, но код не отображается.', quickKey: 'how_to_get'
  });
  assert.equal(created.status, 302);
  const location = created.headers.location;
  const chatId = Number(new URL(location, 'http://localhost').searchParams.get('chat'));
  assert.ok(chatId > 0);

  const chatPage = await guest.get(`/support?chat=${chatId}`);
  assert.equal(chatPage.status, 200);
  assert.match(chatPage.text, /Не приходит код|Оплатил заказ/);

  const emptyMessage = await guest.post(`/api/support/chats/${chatId}/messages`).set('X-CSRF-Token', csrf).send({ body: '   ' });
  assert.equal(emptyMessage.status, 400);

  const apiMessage = await guest.post(`/api/support/chats/${chatId}/messages`).set('X-CSRF-Token', csrf).send({ body: 'Уточняю: заказ ZMB-2026-00001.' });
  assert.equal(apiMessage.status, 201);
  assert.equal(apiMessage.body.messages.length, 2);
  assert.equal(apiMessage.body.messages[1].sender_type, 'system');
  assert.equal(apiMessage.body.messages[1].body, 'Оператор скоро с вами свяжется.');
  const customerMessageId = apiMessage.body.messages[0].id;

  const chatList = await guest.get('/api/support/chats');
  assert.equal(chatList.status, 200);
  assert.ok(chatList.body.chats.some((chat) => chat.id === chatId));

  const guestTyping = await guest.post(`/api/support/chats/${chatId}/typing`).set('X-CSRF-Token', csrf).send({});
  assert.equal(guestTyping.status, 200);
  assert.equal(guestTyping.body.typing.customer, true);

  const admin = newAgent(stack.app);
  await loginAdmin(admin, stack.services);
  const adminList = await admin.get('/admin/support');
  assert.equal(adminList.status, 200);
  const adminChat = await admin.get(`/admin/support/${chatId}`);
  assert.equal(adminChat.status, 200);
  assert.match(adminChat.text, /Уточняю/);

  const receipts = await guest.get(`/api/support/chats/${chatId}/messages`);
  assert.ok(receipts.body.readIds.includes(customerMessageId), 'admin opening chat must mark customer message as read');

  const adminCsrf = await csrfFor(admin, `/admin/support/${chatId}`);
  const adminTyping = await admin.post(`/api/support/chats/${chatId}/typing`).set('X-CSRF-Token', adminCsrf).send({});
  assert.equal(adminTyping.status, 200);
  assert.equal(adminTyping.body.typing.operator, true);
  const typingPoll = await guest.get(`/api/support/chats/${chatId}/messages?after=0`);
  assert.equal(typingPoll.body.typing.operator, true);
  const reply = await admin.post(`/admin/support/${chatId}/reply`).type('form').send({ _csrf: adminCsrf, body: 'Проверяем ваш заказ, код выдадим в течение 5 минут.' });
  assert.equal(reply.status, 302);

  const polled = await guest.get(`/api/support/chats/${chatId}/messages`);
  assert.equal(polled.status, 200);
  assert.equal(polled.body.chat.id, chatId);
  assert.ok(polled.body.messages.some((m) => m.body.includes('Проверяем ваш заказ')));
  const lastId = Math.max(...polled.body.messages.map((m) => m.id));
  const after = await guest.get(`/api/support/chats/${chatId}/messages?after=${lastId}`);
  assert.equal(after.body.messages.length, 0);

  const close = await admin.post(`/admin/support/${chatId}/close`).type('form').send({ _csrf: adminCsrf });
  assert.equal(close.status, 302);
  assert.equal(db(stack).prepare('SELECT status FROM support_chats WHERE id = ?').get(chatId).status, 'closed');

  csrf = await csrfFor(guest, '/support');
  const closedMessage = await guest.post(`/api/support/chats/${chatId}/messages`).set('X-CSRF-Token', csrf).send({ body: 'Есть новости?' });
  assert.notEqual(closedMessage.status, 201);
});

test('admin pages render and key admin mutations work', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const admin = newAgent(stack.app);
  const info = await loginAdmin(admin, stack.services);

  const pages = [
    '/admin', '/admin/orders', '/admin/refunds', '/admin/products', '/admin/products/new',
    '/admin/products/1/edit', '/admin/variants/1/edit', '/admin/categories', '/admin/promos',
    '/admin/promos/new', '/admin/promos/1/edit', '/admin/users', '/admin/inventory',
    '/admin/reviews', '/admin/support', '/admin/webhooks', '/admin/logs'
  ];
  for (const path of pages) {
    const res = await admin.get(path);
    assert.equal(res.status, 200, `GET ${path} as admin (status ${res.status})`);
  }
  assert.equal((await admin.get('/admin/orders/999999')).status, 404);
  assert.equal((await admin.get('/admin/products/999999/edit')).status, 404);

  let csrf = await csrfFor(admin, '/admin/products');
  const beforeActive = db(stack).prepare('SELECT is_active FROM products WHERE id = 1').get().is_active;
  const toggle = await admin.post('/admin/products/1/toggle').type('form').send({ _csrf: csrf });
  assert.equal(toggle.status, 302);
  const afterActive = db(stack).prepare('SELECT is_active FROM products WHERE id = 1').get().is_active;
  assert.notEqual(afterActive, beforeActive);
  const again = await admin.post('/admin/products/1/toggle').type('form').send({ _csrf: csrf });
  assert.equal(again.status, 302);
  assert.equal(db(stack).prepare('SELECT is_active FROM products WHERE id = 1').get().is_active, beforeActive);

  const beforePromo = db(stack).prepare('SELECT is_active FROM promo_codes WHERE id = 1').get().is_active;
  await admin.post('/admin/promos/1/toggle').type('form').send({ _csrf: csrf });
  assert.notEqual(db(stack).prepare('SELECT is_active FROM promo_codes WHERE id = 1').get().is_active, beforePromo);
  await admin.post('/admin/promos/1/toggle').type('form').send({ _csrf: csrf });
  assert.equal(db(stack).prepare('SELECT is_active FROM promo_codes WHERE id = 1').get().is_active, beforePromo);

  const inventoryBefore = db(stack).prepare('SELECT COUNT(*) AS c FROM inventory_keys WHERE variant_id = 1').get().c;
  csrf = await csrfFor(admin, '/admin/inventory');
  const addKeys = await admin.post('/admin/inventory').type('form').send({
    _csrf: csrf, variantId: '1', keys: 'TEST-KEY-ALPHA-0001\nTEST-KEY-ALPHA-0002'
  });
  assert.equal(addKeys.status, 302);
  const inventoryAfter = db(stack).prepare('SELECT COUNT(*) AS c FROM inventory_keys WHERE variant_id = 1').get().c;
  assert.equal(inventoryAfter, inventoryBefore + 2);

  const duplicateKeys = await admin.post('/admin/inventory').type('form').send({
    _csrf: csrf, variantId: '1', keys: 'TEST-KEY-ALPHA-0003\nTEST-KEY-ALPHA-0003'
  });
  assert.equal(duplicateKeys.status, 302);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM inventory_keys WHERE variant_id = 1').get().c, inventoryAfter);

  const duplicateExisting = await admin.post('/admin/inventory').type('form').send({
    _csrf: csrf, variantId: '1', keys: 'TEST-KEY-ALPHA-0001'
  });
  assert.equal(duplicateExisting.status, 302);
  assert.equal(db(stack).prepare('SELECT COUNT(*) AS c FROM inventory_keys WHERE variant_id = 1').get().c, inventoryAfter);

  csrf = await csrfFor(admin, '/admin/categories');
  const addCategory = await admin.post('/admin/categories').type('form').send({
    _csrf: csrf, name: 'Тестовая категория', slug: 'test-category', description: 'Категория для теста', sortOrder: '99', isActive: '1', icon: 'Boxes', accentColor: '#b5f643'
  });
  assert.equal(addCategory.status, 302);
  const category = db(stack).prepare("SELECT * FROM categories WHERE slug = 'test-category'").get();
  assert.ok(category, 'category must be created');

  const logs = db(stack).prepare('SELECT COUNT(*) AS c FROM admin_logs').get().c;
  assert.ok(logs >= 4, 'admin actions must be logged');
  const adminRow = db(stack).prepare('SELECT role FROM users WHERE id = ?').get(info.user.id);
  assert.equal(adminRow.role, 'admin');
});

test('webhook endpoint rejects malformed payload and unknown payment', async (t) => {
  const stack = await createTestStack({ gateway: true });
  t.after(() => stack.close());
  const agent = newAgent(stack.app);
  const csrf = await csrfFor(agent, '/cart');
  await addToCart(agent, csrf, 1, 1);
  const created = await placeOrder(agent, csrf, { email: 'hook@example.com', customerName: 'Hook' });
  const publicId = created.order.public_id;
  await startPayment(agent, csrf, publicId);

  const { signWebhookPayload } = await import('./helpers.js');
  const send = async (payload, timestamp) => {
    const raw = JSON.stringify(payload);
    const sig = signWebhookPayload(stack.config.zombiePay.webhookSecret, raw, timestamp);
    return fetch(`${stack.shopBase}/api/webhooks/zombiepay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...sig },
      body: raw
    });
  };

  const invalidJson = await fetch(`${stack.shopBase}/api/webhooks/zombiepay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"broken"'
  });
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).error.code, 'INVALID_JSON');

  const missingInGateway = await send({ id: 'evt_missing_gateway', type: 'payment.succeeded', data: { payment: { id: 'pay_missing', order_number: 'ZMB-2026-99999', amount: 100, currency: 'RUB', status: 'succeeded' } } });
  assert.equal(missingInGateway.status, 502);
  assert.equal((await missingInGateway.json()).status, 'verification_failed');

  const gwCreate = await fetch(`${stack.gwBase}/api/v1/payments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stack.config.zombiePay.apiSecret}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'orphan-payment-test'
    },
    body: JSON.stringify({ amount: 1000, currency: 'RUB', order_number: 'ZMB-2026-88888' })
  });
  assert.equal(gwCreate.status, 201);
  const orphan = await gwCreate.json();
  const orphanPay = await fetch(`${stack.gwBase}/checkout/${orphan.confirmation_url.split('/checkout/')[1]}/pay`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario: 'success' })
  });
  assert.equal(orphanPay.status, 200);

  const orphanHook = await send({ id: 'evt_orphan_payment', type: 'payment.succeeded', data: { payment: { id: orphan.id, order_number: 'ZMB-2026-88888', amount: 1000, currency: 'RUB', status: 'succeeded' } } });
  assert.equal(orphanHook.status, 200);
  const orphanBody = await orphanHook.json();
  assert.equal(orphanBody.received, true);
  assert.equal(orphanBody.status, 'ignored');
  assert.equal(orphanBody.reason, 'payment_not_found');

  const missingEvent = await send({ type: 'payment.succeeded', data: { payment: {} } });
  assert.equal(missingEvent.status, 400);
  assert.equal((await missingEvent.json()).status, 'invalid_payload');
});
