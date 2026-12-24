import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createTestStack, createAdminUser } from '../helpers.js';
import { rootDir } from '../../src/config.js';

const SHOT_DIR = path.join(rootDir, 'docs', 'screenshots');
const EDGE_PATHS = [
  process.env.E2E_BROWSER_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
].filter(Boolean);

function findBrowser() {
  const found = EDGE_PATHS.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Не найден браузер (Edge/Chrome). Укажите E2E_BROWSER_PATH.');
  return found;
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const stack = await createTestStack();
  const admin = createAdminUser(stack.services, {
    email: 'admin@e2e.local',
    password: 'AdminPassw0rd1',
    name: 'Администратор'
  });

  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true });
  const errors = [];
  const results = [];
  let shotIndex = 0;

  const attachGuards = (page, label) => {
    page.on('pageerror', (err) => errors.push(`[${label}] pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`[${label}] console: ${msg.text()}`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) errors.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
    });
    page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
  };

  const pass = (name) => {
    results.push(name);
    console.log(`PASS  ${name}`);
  };

  const SHOT_FILES = {
    'home-desktop': '01-home-desktop.png',
    'home-mobile': '02-home-mobile.png',
    catalog: '03-catalog.png',
    product: '04-product.png',
    cart: '05-cart.png',
    checkout: '06-checkout.png',
    zombiepay: '07-zombiepay.png',
    'payment-success': '08-payment-success.png',
    'payment-failed': '09-payment-failed.png',
    account: '10-account.png',
    order: '11-order.png',
    refund: '12-refund.png',
    'admin-dashboard': '13-admin-dashboard.png',
    'admin-orders': '14-admin-orders.png',
    'admin-webhooks': '15-admin-webhooks.png',
    support: '16-support.png'
  };

  const shot = async (page, name) => {
    shotIndex += 1;
    const file = SHOT_FILES[name] || `${name}.png`;
    await page.screenshot({ path: path.join(SHOT_DIR, file), fullPage: true });
    return file;
  };

  const newContext = async (options = {}) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'ru-RU',
      reducedMotion: 'reduce',
      ...options
    });
    const page = await context.newPage();
    attachGuards(page, options.label || 'page');
    return { context, page };
  };

  const fillCard = async (page, number) => {
    await page.fill('#gw-card-number', number);
    await page.fill('#gw-card-expiry', '12/30');
    await page.fill('#gw-card-cvc', '123');
    await page.fill('#gw-card-holder', 'IVAN IVANOV');
  };

  const waitImages = async (page) => {
    await page.evaluate(async () => {
      window.scrollTo(0, document.body.scrollHeight);
      await new Promise((r) => setTimeout(r, 300));
      window.scrollTo(0, 0);
      await Promise.all(Array.from(document.images).map((img) => {
        if (img.complete) return Promise.resolve();
        return new Promise((resolve) => {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
          setTimeout(resolve, 3000);
        });
      }));
    });
  };

  try {
    // ---------- 1. Home desktop + mobile ----------
    const desktop = await newContext({ label: 'guest' });
    const page = desktop.page;
    await page.goto(`${stack.shopBase}/`, { waitUntil: 'networkidle' });
    await waitImages(page);
    assert.match(await page.locator('h1').innerText(), /Оживи свой/);
    const broken = await page.evaluate(() => Array.from(document.images)
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.getAttribute('src')));
    assert.deepEqual(broken, [], `Битые изображения на главной: ${broken.join(', ')}`);
    const mascotOk = await page.evaluate(() => {
      const img = document.querySelector('img.mascot');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    assert.equal(mascotOk, true);
    const logos = await page.evaluate(() => Array.from(document.querySelectorAll('.floatlogo img')).every((i) => i.complete && i.naturalWidth > 0));
    assert.equal(logos, true);
    await shot(page, 'home-desktop');
    pass('Главная страница: маскот, логотипы, заголовок');

    {
      const mobile = await newContext({ label: 'mobile', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await mobile.page.goto(`${stack.shopBase}/`, { waitUntil: 'networkidle' });
      await waitImages(mobile.page);
      const overflow = await mobile.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 2, `Горизонтальное переполнение на мобильном: ${overflow}px`);
      await shot(mobile.page, 'home-mobile');
      await mobile.context.close();
      pass('Мобильная главная без горизонтального переполнения');
    }

    // ---------- 2. Catalog: search, filter, sort, pagination ----------
    await page.goto(`${stack.shopBase}/catalog`, { waitUntil: 'networkidle' });
    assert.match(await page.locator('.sectionhead .muted').innerText(), /Найдено:\s*19/);
    assert.ok(await page.locator('.grid .card').count() >= 8);
    await shot(page, 'catalog');
    pass('Каталог: 19 товаров и карточки');

    await page.fill('#globalSearch', 'ChatGPT');
    await Promise.all([page.waitForNavigation(), page.press('#globalSearch', 'Enter')]);
    assert.ok(await page.locator('.grid .card').count() >= 1);
    assert.match(await page.locator('.grid').innerText(), /ChatGPT Plus/);
    assert.match(page.url(), /q=ChatGPT/);
    pass('Поиск товара через шапку');

    await page.goto(`${stack.shopBase}/catalog?category=music`, { waitUntil: 'networkidle' });
    const musicText = await page.locator('.grid').innerText();
    assert.match(musicText, /Spotify Premium/);
    assert.doesNotMatch(musicText, /ChatGPT Plus/);
    pass('Фильтрация по категории');

    await page.goto(`${stack.shopBase}/catalog?sort=price_asc`, { waitUntil: 'networkidle' });
    const ascPrices = await page.locator('.grid .card .price').allInnerTexts();
    const parsePrice = (text) => Number(String(text).replace(/[^\d]/g, ''));
    const ascNums = ascPrices.map(parsePrice);
    assert.ok(ascNums.length > 1);
    for (let i = 1; i < ascNums.length; i += 1) assert.ok(ascNums[i] >= ascNums[i - 1], 'Сортировка по возрастанию цены нарушена');
    pass('Сортировка по стоимости');

    await page.goto(`${stack.shopBase}/catalog`, { waitUntil: 'networkidle' });
    const page2 = page.locator('.pagination a.page-btn', { hasText: /^2$/ }).first();
    assert.equal(await page2.count(), 1, 'Нет кнопки второй страницы');
    await Promise.all([page.waitForNavigation(), page2.click()]);
    assert.match(page.url(), /page=2/);
    assert.ok(await page.locator('.grid .card').count() >= 1);
    pass('Пагинация каталога');

    // ---------- 3. Registration + login via UI ----------
    const userEmail = `e2e_${Date.now()}@example.com`;
    const userPassword = 'E2ePassw0rd1';
    await page.goto(`${stack.shopBase}/register`, { waitUntil: 'networkidle' });
    await page.fill('input[name="name"]', 'Тест Покупатель');
    await page.fill('input[name="email"]', userEmail);
    await page.fill('input[name="password"]', userPassword);
    await page.fill('input[name="confirmPassword"]', userPassword);
    await page.check('input[name="acceptTerms"]');
    await Promise.all([page.waitForURL(/\/account/), page.click('form[action="/register"] button[type="submit"]')]);
    assert.match(await page.locator('body').innerText(), /Личный кабинет/);
    pass('Регистрация пользователя через форму');

    // Logout and login through UI
    await Promise.all([page.waitForURL(/\/$/), page.click('form[action="/logout"] button')]);
    await page.goto(`${stack.shopBase}/login`, { waitUntil: 'networkidle' });
    await page.fill('input[name="email"]', userEmail);
    await page.fill('input[name="password"]', userPassword);
    await Promise.all([page.waitForURL(/\/account/), page.click('form[action="/login"] button[type="submit"]')]);
    pass('Авторизация через форму');

    // ---------- 4. Product: tariff switch, favorite, add to cart ----------
    await page.goto(`${stack.shopBase}/catalog`, { waitUntil: 'networkidle' });
    await Promise.all([page.waitForURL(/\/product\//), page.locator('.grid .card .cover').first().click()]);
    assert.match(page.url(), /\/product\//);
    await waitImages(page);
    const priceBefore = await page.locator('[data-buy-price]').innerText();
    const radios = page.locator('input[name="variantId"]:not([disabled])');
    if (await radios.count() > 1) {
      await radios.nth(1).check({ force: true });
      await page.waitForTimeout(120);
    }
    const priceAfter = await page.locator('[data-buy-price]').innerText();
    assert.notEqual(priceBefore, priceAfter, 'Цена не изменилась при переключении тарифа');
    pass('Открытие товара и переключение тарифа');

    const favBtn = page.locator('[data-fav]').first();
    const favBefore = await favBtn.getAttribute('aria-pressed');
    await favBtn.click();
    await page.waitForFunction((prev) => {
      const el = document.querySelector('[data-fav]');
      return el && el.getAttribute('aria-pressed') !== prev;
    }, favBefore);
    assert.equal(await favBtn.getAttribute('aria-pressed'), 'true');
    pass('Избранное');

    await page.goto(`${stack.shopBase}/product/chatgpt-plus`, { waitUntil: 'networkidle' });
    await waitImages(page);
    const cartCountBefore = Number(await page.locator('#cartCount').innerText() || 0);
    await page.fill('[data-buy-qty]', '2');
    await shot(page, 'product');
    await page.click('[data-buy-submit]');
    await page.waitForFunction((prev) => Number(document.getElementById('cartCount').textContent || 0) > prev, cartCountBefore);
    await page.waitForSelector('[data-buy-form] [data-go-cart]:not([hidden])');
    assert.match(await page.locator('[data-buy-form] [data-go-cart]').innerText(), /В корзину/);
    pass('Добавление товара в корзину');

    // ---------- 5. Cart: quantity, promo, remove ----------
    await page.goto(`${stack.shopBase}/cart`, { waitUntil: 'networkidle' });
    assert.ok(await page.locator('.cart-row').count() >= 1);
    await page.click('[data-cart-inc]');
    await page.waitForFunction(() => Number(document.querySelector('[data-cart-qty-input]')?.value) >= 3);
    await page.click('[data-cart-dec]');
    await page.waitForFunction(() => Number(document.querySelector('[data-cart-qty-input]')?.value) === 2);
    pass('Изменение количества в корзине');

    await page.fill('[data-promo-form] input[name="code"]', 'BRAINS10');
    await Promise.all([page.waitForSelector('.promo-applied'), page.click('[data-promo-form] button[type="submit"]')]);
    assert.match(await page.locator('.summary').innerText(), /Скидка BRAINS10/);
    pass('Применение промокода BRAINS10');

    await page.goto(`${stack.shopBase}/catalog`, { waitUntil: 'networkidle' });
    const countBeforeSecond = Number(await page.locator('#cartCount').innerText() || 0);
    const secondAdd = page.locator('.card', { hasText: 'Claude Pro' }).locator('.addcart[data-add-variant]').first();
    await secondAdd.click();
    await page.waitForFunction((prev) => Number(document.getElementById('cartCount').textContent || 0) > prev, countBeforeSecond);
    await page.locator('.card', { hasText: 'Claude Pro' }).locator('[data-go-cart]:not([hidden])').waitFor();
    await page.goto(`${stack.shopBase}/cart`, { waitUntil: 'networkidle' });
    const rows = page.locator('.cart-row');
    assert.ok(await rows.count() >= 2, 'Второй товар не добавился в корзину');
    const rowId = await rows.last().getAttribute('data-cart-item');
    const countBeforeRemove = await rows.count();
    await page.click(`[data-cart-remove="${rowId}"]`);
    await page.waitForFunction((n) => document.querySelectorAll('.cart-row').length < n, countBeforeRemove);
    assert.equal(await page.locator('.cart-row').count(), 1);
    pass('Удаление товара из корзины');

    await waitImages(page);
    await shot(page, 'cart');
    pass('Корзина с промокодом');

    // ---------- 6. Checkout -> ZombiePay (declined) -> retry (success) ----------
    await Promise.all([page.waitForURL(/\/checkout/), page.click('.summary a.btn.primary')]);
    await page.waitForSelector('[data-checkout-form]');
    await waitImages(page);
    await shot(page, 'checkout');
    pass('Страница оформления заказа');

    await Promise.all([
      page.waitForURL(`${stack.gwBase}/checkout/**`, { timeout: 15000 }),
      page.click('[data-checkout-submit]')
    ]);
    await page.waitForSelector('#gw-pay-form');
    await fillCard(page, '4111 1111 1111 0002');
    await waitImages(page);
    await shot(page, 'zombiepay');
    pass('Переход в ZombiePay');

    await page.click('#gw-pay-btn');
    await page.waitForURL(/\/order\//, { timeout: 15000 });
    await page.waitForSelector('.status-badge.status-failed', { timeout: 15000 });
    await waitImages(page);
    await shot(page, 'payment-failed');
    pass('Неуспешная оплата (declined)');

    await page.click('[data-pay-order]');
    await page.waitForURL(`${stack.gwBase}/checkout/**`, { timeout: 15000 });
    await page.waitForSelector('#gw-pay-form');
    await fillCard(page, '4242 4242 4242 4242');
    await page.click('#gw-pay-btn');
    await page.waitForURL(/\/order\//, { timeout: 15000 });
    await page.waitForSelector('.key-code', { timeout: 15000 });
    const orderUrl = page.url();
    const keys = await page.locator('.key-code').allInnerTexts();
    assert.equal(keys.length, 2, 'Ожидались 2 выданных кода');
    assert.equal(new Set(keys).size, keys.length, 'Коды не уникальны');
    for (const key of keys) assert.match(key.trim(), /^ZMB-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await waitImages(page);
    await shot(page, 'payment-success');
    pass('Повторная оплата и выдача уникальных ключей');

    const reviewForm = page.locator('.order-reviews form').first();
    assert.equal(await reviewForm.count(), 1, 'На странице заказа нет формы отзыва');
    await reviewForm.locator('.star-rating label').first().click();
    await Promise.all([
      page.waitForNavigation(),
      reviewForm.locator('button[type="submit"]').click()
    ]);
    assert.match(await page.locator('body').innerText(), /Спасибо! Отзыв опубликован/);
    assert.match(await page.locator('#reviews').innerText(), /Вы уже оставили отзыв/);
    pass('Отзыв сразу после покупки только звёздами');

    // ---------- 7. Refund request ----------
    await page.selectOption('#refund select[name="reasonCode"]', 'not_activated');
    await page.fill('#refund textarea[name="comment"]', 'Код не активируется в сервисе, прошу вернуть средства.');
    await Promise.all([page.waitForNavigation(), page.click('#refund button[type="submit"]')]);
    await page.waitForSelector('.refund-status');
    assert.match(await page.locator('.refund-status').innerText(), /Заявка №/);
    await waitImages(page);
    await shot(page, 'refund');
    pass('Создание заявки на возврат');

    await page.goto(`${stack.shopBase}/account`, { waitUntil: 'networkidle' });
    await waitImages(page);
    await shot(page, 'account');
    pass('Личный кабинет');

    // ---------- 8. Support chat from customer ----------
    await page.goto(`${stack.shopBase}/support`, { waitUntil: 'networkidle' });
    await page.fill('form[action="/support/chats"] input[name="subject"]', 'Не активируется код');
    await page.fill('form[action="/support/chats"] textarea[name="message"]', 'Здравствуйте! Код не активируется, что делать?');
    await Promise.all([page.waitForNavigation(), page.click('form[action="/support/chats"] button[type="submit"]')]);
    await page.waitForSelector('[data-support-chat]');
    assert.match(await page.locator('[data-chat-messages]').innerText(), /Код не активируется/);
    pass('Обращение в поддержку');

    // ---------- 9. Admin panel ----------
    const adminCtx = await newContext({ label: 'admin' });
    const adminPage = adminCtx.page;
    await adminPage.goto(`${stack.shopBase}/login`, { waitUntil: 'networkidle' });
    await adminPage.fill('input[name="email"]', admin.email);
    await adminPage.fill('input[name="password"]', admin.password);
    await Promise.all([adminPage.waitForURL(/\/account/), adminPage.click('form[action="/login"] button[type="submit"]')]);

    await adminPage.goto(`${stack.shopBase}/admin`, { waitUntil: 'networkidle' });
    await waitImages(adminPage);
    assert.match(await adminPage.locator('body').innerText(), /Обзор магазина/);
    await shot(adminPage, 'admin-dashboard');
    pass('Административная панель');

    await adminPage.goto(`${stack.shopBase}/admin/orders`, { waitUntil: 'networkidle' });
    await waitImages(adminPage);
    assert.ok(await adminPage.locator('table.data-table tbody tr').count() >= 1);
    await shot(adminPage, 'admin-orders');
    pass('Админка: заказы');

    await adminPage.goto(`${stack.shopBase}/admin/refunds`, { waitUntil: 'networkidle' });
    await waitImages(adminPage);
    const approveForm = adminPage.locator('form[action$="/approve"]').first();
    assert.equal(await approveForm.count(), 1, 'Нет заявки на возврат для одобрения');
    await Promise.all([adminPage.waitForNavigation(), approveForm.locator('button[type="submit"]').click()]);
    assert.match(await adminPage.locator('body').innerText(), /одобрен|возврат/i);
    pass('Одобрение возврата администратором');

    await adminPage.goto(`${stack.shopBase}/admin/webhooks`, { waitUntil: 'networkidle' });
    await waitImages(adminPage);
    const webhookRows = await adminPage.locator('table.data-table tbody tr').count();
    assert.ok(webhookRows >= 1, 'Журнал вебхуков пуст');
    await shot(adminPage, 'admin-webhooks');
    pass('Журнал вебхуков');

    await adminPage.goto(`${stack.shopBase}/admin/support`, { waitUntil: 'networkidle' });
    await Promise.all([adminPage.waitForURL(/\/admin\/support\/\d+/), adminPage.locator('a.btn', { hasText: 'Открыть' }).first().click()]);
    await adminPage.fill('form[action$="/reply"] textarea[name="body"]', 'Здравствуйте! Возврат уже одобрен, средства поступят в течение 3 рабочих дней.');
    await Promise.all([adminPage.waitForNavigation(), adminPage.click('form[action$="/reply"] button[type="submit"]')]);
    assert.match(await adminPage.locator('.chat-messages').innerText(), /Возврат уже одобрен/);
    pass('Ответ администратора в поддержке');

    // ---------- 10. Customer sees admin reply and refunded order ----------
    const chatUrl = await page.locator('[data-support-chat]').getAttribute('data-support-chat');
    await page.goto(`${stack.shopBase}/support?chat=${chatUrl}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('[data-chat-messages]')?.innerText.includes('Возврат уже одобрен'), null, { timeout: 8000 });
    await waitImages(page);
    await shot(page, 'support');
    pass('Покупатель видит ответ поддержки');

    await page.goto(orderUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('.status-badge.status-refunded', { timeout: 8000 });
    await waitImages(page);
    await shot(page, 'order');
    pass('Заказ после возврата');

    // ---------- 11. Corner support widget: typing, auto-reply, live admin, read receipts ----------
    const widgetGuest = await newContext({ label: 'widget-guest' });
    const widgetPage = widgetGuest.page;
    await widgetPage.goto(`${stack.shopBase}/`, { waitUntil: 'networkidle' });
    await widgetPage.click('[data-support-toggle]');
    await widgetPage.waitForSelector('[data-support-window]:not([hidden])');
    await widgetPage.click('[data-support-quick] [data-quick-key="how_to_get"]');
    await widgetPage.waitForSelector('[data-support-window] [data-typing-indicator]', { timeout: 4000 });
    assert.match(await widgetPage.locator('[data-support-status]').innerText(), /печатает/);
    await widgetPage.waitForFunction(() => {
      const box = document.querySelector('[data-support-messages]');
      return box && box.innerText.includes('После подтверждения оплаты');
    }, null, { timeout: 6000 });
    pass('Виджет поддержки: автоответ с имитацией печати');

    await widgetPage.fill('[data-support-form] input[name="body"]', 'Проверьте мой заказ, пожалуйста');
    await widgetPage.press('[data-support-form] input[name="body"]', 'Enter');
    await widgetPage.waitForFunction(() => {
      const box = document.querySelector('[data-support-messages]');
      return box && box.innerText.includes('Проверьте мой заказ');
    });
    const customerMsg = widgetPage.locator('[data-support-window] .chat-msg.chat-customer').last();
    assert.equal((await customerMsg.locator('.chat-ticks').innerText()).trim(), '✓');
    await widgetPage.waitForSelector('[data-support-window] [data-typing-indicator]', { timeout: 4000 });
    await widgetPage.waitForFunction(() => {
      const box = document.querySelector('[data-support-messages]');
      return box && box.innerText.includes('Оператор скоро с вами свяжется');
    }, null, { timeout: 5000 });
    pass('Виджет поддержки: автоответ для произвольного вопроса');

    await adminPage.goto(`${stack.shopBase}/admin/support`, { waitUntil: 'networkidle' });
    const widgetChatRow = adminPage.locator('table.data-table tbody tr', { hasText: 'Как получить товар?' }).first();
    await Promise.all([
      adminPage.waitForURL(/\/admin\/support\/\d+/),
      widgetChatRow.locator('a.btn', { hasText: 'Открыть' }).click()
    ]);
    await adminPage.waitForSelector('[data-admin-chat]');
    await widgetPage.waitForFunction(() => {
      const messages = document.querySelectorAll('[data-support-window] .chat-msg.chat-customer');
      const msg = messages[messages.length - 1];
      const ticks = msg && msg.querySelector('.chat-ticks');
      return ticks && ticks.classList.contains('read') && ticks.textContent.trim() === '✓✓';
    }, null, { timeout: 6000 });
    pass('Виджет поддержки: галочки «прочитано»');

    await adminPage.fill('[data-admin-chat-form] textarea[name="body"]', 'Сейчас всё проверим');
    await widgetPage.waitForSelector('[data-support-window] [data-typing-indicator]', { timeout: 5000 });
    assert.match(await widgetPage.locator('[data-support-status]').innerText(), /печатает/);
    await Promise.all([
      adminPage.waitForNavigation(),
      adminPage.click('[data-admin-chat-form] button[type="submit"]')
    ]);
    await widgetPage.waitForFunction(() => {
      const box = document.querySelector('[data-support-messages]');
      return box && box.innerText.includes('Сейчас всё проверим');
    }, null, { timeout: 6000 });
    pass('Виджет поддержки: живой ответ админа с индикатором печати');

    await widgetGuest.context.close();
    await adminCtx.context.close();

    assert.deepEqual(errors, [], `Ошибки браузера:\n${errors.join('\n')}`);
    console.log(`\nE2E OK: ${results.length} проверок, ${shotIndex} скриншотов в docs/screenshots/`);
  } finally {
    await browser.close().catch(() => {});
    await stack.close();
  }
}

main().catch((error) => {
  console.error('E2E FAILED:', error);
  process.exitCode = 1;
});
