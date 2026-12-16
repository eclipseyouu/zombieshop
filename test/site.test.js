import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Agent, CARDS, createTestEnv, createGuestOrder, payOrder, fetchOrderStatus, waitFor,
  registerUser, loginAdmin, extractCsrf, addProductToCart,
} from './helpers.js';

test('site: основные страницы, robots.txt, sitemap.xml, 404 и health-check', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    for (const [path, marker] of [
      ['/', 'ZombieShop'],
      ['/catalog', 'Каталог'],
      ['/catalog?q=chatgpt', 'ChatGPT'],
      ['/catalog?category=ai&sort=price_asc', 'Каталог'],
      ['/product/chatgpt-plus', 'ChatGPT'],
      ['/cart', 'Корзина'],
      ['/login', 'Вход'],
      ['/register', 'Регистрация'],
      ['/docs', 'Документация'],
      ['/docs/architecture', 'Документация'],
    ]) {
      const response = await agent.get(path);
      assert.equal(response.status, 200, `${path} должен отвечать 200`);
      assert.ok(response.text.includes(marker), `${path} должен содержать «${marker}»`);
    }

    const notFound = await agent.get('/definitely-not-a-page');
    assert.equal(notFound.status, 404);
    assert.match(notFound.text, /404/);

    const missingProduct = await agent.get('/product/no-such-product');
    assert.equal(missingProduct.status, 404);

    const robots = await agent.get('/robots.txt');
    assert.equal(robots.status, 200);
    assert.match(robots.text, /Sitemap:/i);
    assert.match(robots.text, /Disallow: \/admin/i);

    const sitemap = await agent.get('/sitemap.xml');
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.text, /<urlset/);
    assert.match(sitemap.text, /\/product\/chatgpt-plus/);

    const health = await agent.get('/api/health');
    assert.equal(health.json().ok, true);

    const favAnon = await agent.get('/favorites');
    assert.equal(favAnon.status, 302);
    assert.match(favAnon.location, /^\/login/);

    const checkoutEmpty = await agent.get('/checkout');
    assert.equal(checkoutEmpty.status, 302);
    assert.equal(checkoutEmpty.location, '/cart');

    const adminAnon = await agent.get('/admin');
    assert.equal(adminAnon.status, 302);
    assert.match(adminAnon.location, /^\/admin\/login/);
  } finally {
    await env.close();
  }
});

test('site: каталог фильтрует по категории, ищет по названию и сортирует по цене', async () => {
  const env = await createTestEnv();
  try {
    const products = env.rt.products;
    const all = products.list({ perPage: 48 });
    assert.ok(all.items.length >= 10);
    assert.equal(all.total, all.items.length);

    const categories = env.rt.db.prepare('SELECT slug FROM categories ORDER BY id').all();
    const categorySlug = categories[0].slug;
    const filtered = products.list({ category: categorySlug, perPage: 48 });
    assert.ok(filtered.items.length > 0);
    assert.ok(filtered.items.every((item) => item.category_slug === categorySlug));

    const search = products.list({ q: 'chatgpt', perPage: 48 });
    assert.ok(search.items.length > 0);
    assert.ok(search.items.every((item) => `${item.title} ${item.tagline} ${item.category_name}`.toLowerCase().includes('chatgpt')));

    const asc = products.list({ sort: 'price_asc', perPage: 48 }).items.map((item) => item.min_price);
    const desc = products.list({ sort: 'price_desc', perPage: 48 }).items.map((item) => item.min_price);
    assert.deepEqual(asc, [...asc].sort((a, b) => a - b));
    assert.deepEqual(desc, [...desc].sort((a, b) => b - a));

    const page1 = products.list({ perPage: 5, page: 1 });
    const page2 = products.list({ perPage: 5, page: 2 });
    assert.equal(page1.items.length, 5);
    assert.ok(page2.items.length > 0);
    const ids1 = new Set(page1.items.map((item) => item.id));
    assert.ok(page2.items.every((item) => !ids1.has(item.id)));
    assert.equal(page1.totalPages, Math.ceil(page1.total / 5));
  } finally {
    await env.close();
  }
});

test('site: корзина, изменение количества, промокоды и оформление заказа со скидкой', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const product = env.rt.db.prepare("SELECT * FROM products WHERE slug = 'chatgpt-plus'").get();
    const variant = env.rt.db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id LIMIT 1').get(product.id);
    await addProductToCart(agent, { slug: 'chatgpt-plus', variantId: variant.id, qty: 1 });

    const cartPage = await agent.get('/cart');
    assert.equal(cartPage.status, 200);
    assert.ok(cartPage.text.includes(product.title));
    let csrf = extractCsrf(cartPage.text);

    const qtyPage = await agent.post('/cart/qty', { _csrf: csrf, variantId: variant.id, qty: 2 });
    assert.equal(qtyPage.status, 302);

    const cartWithPromo = await agent.post('/cart/promo', { _csrf: csrf, code: 'BRAINS10' });
    assert.equal(cartWithPromo.status, 302);
    const invalidPromo = await agent.post('/cart/promo', { _csrf: csrf, code: 'NOPE-PROMO' });
    assert.equal(invalidPromo.status, 302);

    const checkoutPage = await agent.get('/checkout');
    assert.equal(checkoutPage.status, 200);
    csrf = extractCsrf(checkoutPage.text);
    const created = await agent.post('/checkout', { _csrf: csrf, email: 'promo@zombieshop.test', name: 'Промо Тестер' });
    assert.equal(created.status, 302);
    assert.match(created.location, /^\/order\//);

    const publicId = created.location.match(/^\/order\/([A-Z0-9-]+)/)[1];
    const order = env.rt.db.prepare('SELECT * FROM orders WHERE public_id = ?').get(publicId);
    const expectedSubtotal = variant.price_kopecks * 2;
    assert.equal(order.subtotal_kopecks, expectedSubtotal);
    assert.equal(order.promo_code, 'BRAINS10');
    assert.equal(order.discount_kopecks, Math.round(expectedSubtotal * 0.1));
    assert.equal(order.total_kopecks, expectedSubtotal - order.discount_kopecks);
    const item = env.rt.db.prepare('SELECT * FROM order_items WHERE order_id = ?').get(order.id);
    assert.equal(item.qty, 2);

    const cartAfter = await agent.get('/cart');
    assert.equal(cartAfter.status, 200);
    assert.match(cartAfter.text, /В корзине пока тихо|пуст/i);

    const ordersBefore = Number(env.rt.db.prepare('SELECT COUNT(*) AS c FROM orders').get().c);
    const badEmail = await addProductToCart(agent, { slug: 'chatgpt-plus', variantId: variant.id, qty: 1 }).then(async () => {
      const page = await agent.get('/checkout');
      const bad = await agent.post('/checkout', { _csrf: extractCsrf(page.text), email: 'not-an-email', name: '' });
      return bad;
    });
    assert.equal(badEmail.status, 302);
    assert.equal(badEmail.location, '/checkout');
    const ordersAfter = Number(env.rt.db.prepare('SELECT COUNT(*) AS c FROM orders').get().c);
    assert.equal(ordersAfter, ordersBefore, 'заказ с некорректным e-mail не должен создаваться');
  } finally {
    await env.close();
  }
});

test('site: избранное — добавление и удаление через JSON API, страница избранного', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    await registerUser(agent, { email: 'fav-user@zombieshop.test' });
    const product = env.rt.db.prepare('SELECT * FROM products ORDER BY id LIMIT 1').get();
    const csrf = await agent.csrf('/');

    const headers = { 'X-CSRF-Token': csrf, Accept: 'application/json' };
    const added = await agent.request('/favorites/toggle', { method: 'POST', json: { productId: product.id }, headers });
    assert.equal(added.status, 200);
    assert.equal(added.json().favorited, true);

    const favPage = await agent.get('/favorites');
    assert.equal(favPage.status, 200);
    assert.ok(favPage.text.includes(product.title));

    const removed = await agent.request('/favorites/toggle', { method: 'POST', json: { productId: product.id }, headers });
    assert.equal(removed.status, 200);
    assert.equal(removed.json().favorited, false);

    const unknown = await agent.request('/favorites/toggle', { method: 'POST', json: { productId: 999999 }, headers });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.json().notFound, true);

    const anonymous = new Agent(env);
    const anonCsrf = await anonymous.csrf('/');
    const denied = await anonymous.request('/favorites/toggle', { method: 'POST', json: { productId: product.id }, headers: { 'X-CSRF-Token': anonCsrf, Accept: 'application/json' } });
    assert.equal(denied.status, 401);
  } finally {
    await env.close();
  }
});

test('site: отзыв можно оставить только после покупки и только один раз', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const email = 'reviewer@zombieshop.test';
    await registerUser(agent, { email, name: 'Отзывчивый Покупатель' });
    const product = env.rt.db.prepare("SELECT * FROM products WHERE slug = 'chatgpt-plus'").get();
    const baseline = Number(env.rt.db.prepare('SELECT COUNT(*) AS c FROM reviews WHERE product_id = ?').get(product.id).c);
    const countReviews = (productId) => Number(env.rt.db.prepare('SELECT COUNT(*) AS c FROM reviews WHERE product_id = ?').get(productId).c);

    const noPurchasePage = await agent.get('/product/chatgpt-plus');
    let csrf = extractCsrf(noPurchasePage.text);
    const rejected = await agent.post('/product/chatgpt-plus/review', { _csrf: csrf, rating: 5, text: 'Отличный товар, всё работает быстро' });
    assert.equal(rejected.status, 302);
    assert.equal(countReviews(product.id), baseline);

    const order = await createGuestOrder(agent, { email, name: 'Отзывчивый Покупатель' });
    await payOrder(env, agent, order, CARDS.success);
    await waitFor(async () => (await fetchOrderStatus(agent, order)).status === 'paid', { label: 'order paid' });

    const productPage = await agent.get('/product/chatgpt-plus');
    csrf = extractCsrf(productPage.text);
    const invalidRating = await agent.post('/product/chatgpt-plus/review', { _csrf: csrf, rating: 9, text: 'Супер пупер товар' });
    assert.equal(invalidRating.status, 302);
    assert.equal(countReviews(product.id), baseline);

    const tooShort = await agent.post('/product/chatgpt-plus/review', { _csrf: csrf, rating: 5, text: 'ок' });
    assert.equal(tooShort.status, 302);
    assert.equal(countReviews(product.id), baseline);

    const text = 'Ключ пришёл сразу после оплаты, подписка активировалась без проблем';
    const published = await agent.post('/product/chatgpt-plus/review', { _csrf: csrf, rating: 5, text });
    assert.equal(published.status, 302);
    const mine = env.rt.db.prepare('SELECT * FROM reviews WHERE product_id = ? AND user_id = ?').all(product.id, env.rt.db.prepare('SELECT id FROM users WHERE email = ?').get(email).id);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].rating, 5);
    assert.equal(mine[0].status, 'published');
    assert.equal(countReviews(product.id), baseline + 1);

    const pageWithReview = await agent.get('/product/chatgpt-plus');
    assert.ok(pageWithReview.text.includes(text));

    const duplicate = await agent.post('/product/chatgpt-plus/review', { _csrf: csrf, rating: 4, text: 'Повторный отзыв на тот же товар' });
    assert.equal(duplicate.status, 302);
    assert.equal(countReviews(product.id), baseline + 1);

    const otherProduct = env.rt.db.prepare("SELECT * FROM products WHERE slug != 'chatgpt-plus' ORDER BY id LIMIT 1").get();
    const otherBaseline = countReviews(otherProduct.id);
    const otherPage = await agent.get(`/product/${otherProduct.slug}`);
    const otherCsrf = extractCsrf(otherPage.text);
    await agent.post(`/product/${otherProduct.slug}/review`, { _csrf: otherCsrf, rating: 5, text: 'Не покупал, но пишу отзыв' });
    assert.equal(countReviews(otherProduct.id), otherBaseline);
  } finally {
    await env.close();
  }
});

test('site: чат поддержки — FAQ, сообщения гостя, ответ оператора', async () => {
  const env = await createTestEnv();
  try {
    const guest = new Agent(env);
    const csrf = await guest.csrf('/');
    const chatToken = 'guesttoken1234567890abcdef';
    const headers = { 'X-CSRF-Token': csrf, 'X-Chat-Token': chatToken };
    const jsonHeaders = { ...headers, Accept: 'application/json', 'Content-Type': 'application/json' };

    const faq = await guest.get('/api/chat/faq');
    assert.equal(faq.status, 200);
    const faqData = faq.json();
    assert.equal(faqData.ok, true);
    assert.ok(faqData.items.length >= 3);

    const missingToken = await guest.request('/api/chat/messages', { method: 'GET', headers: { 'X-CSRF-Token': csrf } });
    assert.equal(missingToken.status, 400);

    const faqAnswer = await guest.request('/api/chat/faq', { method: 'POST', json: { faqId: faqData.items[0].id, chatToken }, headers });
    assert.equal(faqAnswer.status, 200);
    const answer = faqAnswer.json();
    assert.equal(answer.ok, true);
    assert.ok(answer.threadId);
    assert.equal(answer.messages.length, 2);
    assert.equal(answer.messages[0].sender, 'customer');
    assert.equal(answer.messages[1].sender, 'bot');

    const sent = await guest.request('/api/chat/messages', { method: 'POST', json: { body: 'Здравствуйте! Не пришёл ключ после оплаты', chatToken }, headers: jsonHeaders });
    assert.equal(sent.status, 200);
    const sentData = sent.json();
    assert.equal(sentData.ok, true);
    assert.equal(sentData.message.sender, 'customer');
    assert.equal(sentData.message.body, 'Здравствуйте! Не пришёл ключ после оплаты');
    const threadId = sentData.threadId;

    const emptyMessage = await guest.request('/api/chat/messages', { method: 'POST', json: { body: '   ', chatToken }, headers: jsonHeaders });
    assert.ok(emptyMessage.status >= 400 && emptyMessage.status < 500);

    const list = await guest.request('/api/chat/messages', { method: 'GET', headers });
    assert.equal(list.status, 200);
    const listData = list.json();
    assert.equal(listData.threadId, threadId);
    assert.equal(listData.authenticated, false);
    assert.ok(listData.messages.length >= 3);
    assert.ok(listData.messages.some((m) => m.body.includes('Не пришёл ключ')));

    const admin = new Agent(env);
    await loginAdmin(admin);
    const chatsPage = await admin.get('/admin/chats');
    assert.equal(chatsPage.status, 200);
    assert.ok(chatsPage.text.includes('Не пришёл ключ'));
    const adminCsrf = extractCsrf(chatsPage.text);
    const reply = await admin.post(`/admin/chats/${threadId}/messages`, { _csrf: adminCsrf, body: 'Здравствуйте! Сейчас проверим ваш платёж.' });
    assert.equal(reply.status, 302);

    const afterReply = await guest.request(`/api/chat/messages?after=${listData.messages[listData.messages.length - 1].id}`, { method: 'GET', headers });
    const newMessages = afterReply.json().messages;
    assert.equal(newMessages.length, 1);
    assert.equal(newMessages[0].sender, 'support');
    assert.equal(newMessages[0].body, 'Здравствуйте! Сейчас проверим ваш платёж.');

    const adminApi = await admin.get(`/admin/api/chats/${threadId}/messages`);
    assert.equal(adminApi.status, 200);
    assert.ok(adminApi.json().messages.length >= 4);

    const anonAdminApi = await new Agent(env).get(`/admin/api/chats/${threadId}/messages`);
    assert.equal(anonAdminApi.status, 401);
  } finally {
    await env.close();
  }
});

test('site: регистрация, выход, вход и личный кабинет', async () => {
  const env = await createTestEnv();
  try {
    const agent = new Agent(env);
    const email = 'account-user@zombieshop.test';
    await registerUser(agent, { email, name: 'Личный Кабинет' });

    const account = await agent.get('/account');
    assert.equal(account.status, 200);
    assert.ok(account.text.includes('Личный Кабинет'));

    let csrf = extractCsrf(account.text);
    const logout = await agent.post('/logout', { _csrf: csrf });
    assert.equal(logout.status, 302);
    const afterLogout = await agent.get('/account');
    assert.equal(afterLogout.status, 302);
    assert.match(afterLogout.location, /^\/login/);

    const duplicate = new Agent(env);
    const registerPage = await duplicate.get('/register');
    const duplicateAttempt = await duplicate.post('/register', { _csrf: extractCsrf(registerPage.text), email, password: 'another-pass-123', name: 'Дубль' });
    assert.equal(duplicateAttempt.status, 400);

    const loginPage = await agent.get('/login');
    csrf = extractCsrf(loginPage.text);
    const wrong = await agent.post('/login', { _csrf: csrf, email, password: 'wrong-password' });
    assert.equal(wrong.status, 401);

    const loginAgain = await agent.get('/login');
    const ok = await agent.post('/login', { _csrf: extractCsrf(loginAgain.text), email, password: 'zombie-pass-123' });
    assert.equal(ok.status, 302);
    const accountAgain = await agent.get('/account');
    assert.equal(accountAgain.status, 200);
  } finally {
    await env.close();
  }
});
