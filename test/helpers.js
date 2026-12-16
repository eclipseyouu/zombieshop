import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { seedDatabase } from '../src/seed.js';
import { createGateway } from '../gateway/app.js';
import { createRuntime } from '../src/runtime.js';
import { createApp } from '../src/app.js';
import { signWebhook } from '../src/payments/signing.js';

export const EMULATOR_API_KEY = 'zshop_emulator_key';
export const EMULATOR_WEBHOOK_SECRET = 'zshop_emulator_secret';
export const ADMIN_PASSWORD = 'test-admin-password';

export const CARDS = {
  success: '4242 4242 4242 4242',
  insufficient: '4000 0000 0000 0002',
  expired: '4000 0000 0000 0069',
  gatewayError: '4000 0000 0000 0119',
  delayed: '4000 0000 0000 0127',
  duplicate: '4000 0000 0000 0101',
};

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export function listen(app, port, host) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => resolve(server));
    server.once('error', reject);
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(predicate, { timeout = 4000, interval = 30, label = 'condition' } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out waiting for ${label}${suffix}`);
}

export async function createTestEnv(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zombieshop-test-'));
  const databasePath = path.join(dir, 'shop.db');
  const shopPort = await freePort();
  const gatewayPort = await freePort();
  const shopUrl = `http://localhost:${shopPort}`;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const gateway = createGateway({
    publicBaseUrl: gatewayUrl,
    webhookUrl: `${shopUrl}/api/payments/webhook`,
    webhookDelayMs: options.webhookDelayMs ?? 25,
    webhookRetryDelaysMs: options.webhookRetryDelaysMs ?? [40, 80, 160],
    webhookTimeoutMs: 2000,
    delayedWebhookMs: options.delayedWebhookMs ?? 350,
    duplicateWebhookGapMs: options.duplicateWebhookGapMs ?? 40,
    logger: null,
  });
  const gatewayServer = await listen(gateway.app, gatewayPort, '127.0.0.1');

  const config = {
    port: shopPort,
    baseUrl: shopUrl,
    databasePath,
    sessionSecret: 'test-session-secret',
    adminPassword: ADMIN_PASSWORD,
    provider: 'emulator',
    emulator: {
      baseUrl: gatewayUrl,
      apiKey: EMULATOR_API_KEY,
      webhookSecret: EMULATOR_WEBHOOK_SECRET,
    },
    yookassa: { shopId: '', secretKey: '', baseUrl: '' },
  };

  const rt = createRuntime(config);
  seedDatabase(rt.db);
  const app = createApp(rt);
  const shopServer = await listen(app, shopPort, '127.0.0.1');

  return {
    dir,
    databasePath,
    shopUrl,
    gatewayUrl,
    config,
    rt,
    gateway,
    async close() {
      await new Promise((resolve) => shopServer.close(resolve));
      await new Promise((resolve) => gatewayServer.close(resolve));
      try { rt.db.close(); } catch { /* already closed */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

export class Agent {
  constructor(env) {
    this.env = env;
    this.cookies = new Map();
  }

  cookieHeader(url) {
    const host = new URL(url).hostname;
    const jar = this.cookies.get(host);
    if (!jar || jar.size === 0) return '';
    return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  storeCookies(url, response) {
    const host = new URL(url).hostname;
    const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    if (!list.length) return;
    const jar = this.cookies.get(host) || new Map();
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(';');
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === '';
      if (expired) jar.delete(name);
      else jar.set(name, value);
    }
    this.cookies.set(host, jar);
  }

  resolve(target) {
    if (/^https?:\/\//i.test(target)) return target;
    return `${this.env.shopUrl}${target}`;
  }

  async request(target, { method = 'GET', form, json, headers = {}, body } = {}) {
    const url = this.resolve(target);
    const finalHeaders = { ...headers };
    const cookie = this.cookieHeader(url);
    if (cookie) finalHeaders.Cookie = cookie;
    let payload = body;
    if (form !== undefined) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(form)) {
        if (value === undefined || value === null) continue;
        params.append(key, String(value));
      }
      payload = params.toString();
      finalHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (json !== undefined) {
      payload = JSON.stringify(json);
      finalHeaders['Content-Type'] = 'application/json';
    }
    const response = await fetch(url, { method, headers: finalHeaders, body: payload, redirect: 'manual' });
    this.storeCookies(url, response);
    const text = await response.text();
    return {
      status: response.status,
      location: response.headers.get('location'),
      contentType: response.headers.get('content-type') || '',
      text,
      json: () => JSON.parse(text),
    };
  }

  get(target, options = {}) {
    return this.request(target, { ...options, method: 'GET' });
  }

  post(target, form = {}, options = {}) {
    return this.request(target, { ...options, method: 'POST', form });
  }

  async csrf(target = '/') {
    const page = await this.get(target);
    const match = page.text.match(/<meta name="csrf-token" content="([^"]+)">/);
    if (!match) throw new Error(`CSRF meta tag not found on ${target} (status ${page.status})`);
    return match[1];
  }

  async postForm(target, fields = {}, { csrfFrom = '/', headers = {} } = {}) {
    const token = await this.csrf(csrfFrom);
    return this.post(target, { _csrf: token, ...fields }, { headers });
  }
}

export function extractCsrf(html) {
  const match = html.match(/<meta name="csrf-token" content="([^"]+)">/);
  if (!match) throw new Error('CSRF token not found in HTML');
  return match[1];
}

export function extractOrderPath(location) {
  if (!location) throw new Error('Missing redirect location');
  const match = location.match(/^\/order\/([A-Z0-9-]+)\?token=([a-zA-Z0-9_-]+)/);
  if (!match) throw new Error(`Unexpected order redirect: ${location}`);
  return { publicId: match[1], token: match[2], path: location };
}

export async function addProductToCart(agent, { slug = 'chatgpt-plus', variantId = 1, qty = 1 } = {}) {
  const productPage = await agent.get(`/product/${slug}`);
  if (productPage.status !== 200) throw new Error(`Product page ${slug} returned ${productPage.status}`);
  const token = extractCsrf(productPage.text);
  const variantMatch = productPage.text.match(new RegExp(`name="variantId" value="${variantId}"`));
  if (!variantMatch) throw new Error(`Variant ${variantId} not found on product ${slug}`);
  const added = await agent.post('/cart/add', { _csrf: token, slug, variantId, qty });
  if (added.status !== 302) throw new Error(`cart/add returned ${added.status}`);
  return { added };
}

export async function createGuestOrder(agent, { slug = 'chatgpt-plus', variantId = 1, qty = 1, email = 'guest@zombieshop.test', name = 'Гость Тестовый' } = {}) {
  await addProductToCart(agent, { slug, variantId, qty });
  const checkoutPage = await agent.get('/checkout');
  if (checkoutPage.status !== 200) throw new Error(`/checkout returned ${checkoutPage.status}`);
  const csrf = extractCsrf(checkoutPage.text);
  const created = await agent.post('/checkout', { _csrf: csrf, email, name });
  if (created.status !== 302) throw new Error(`/checkout POST returned ${created.status}: ${created.text.slice(0, 200)}`);
  return extractOrderPath(created.location);
}

export async function startPayment(agent, order) {
  const orderPage = await agent.get(order.path);
  if (orderPage.status !== 200) throw new Error(`Order page returned ${orderPage.status}`);
  const csrf = extractCsrf(orderPage.text);
  const pay = await agent.post(`/order/${order.publicId}/pay`, { _csrf: csrf, token: order.token });
  if (pay.status !== 302) throw new Error(`/order/:id/pay returned ${pay.status}`);
  return pay.location;
}

export async function openGatewayPage(agent, confirmationUrl) {
  const url = new URL(confirmationUrl);
  const page = await agent.get(confirmationUrl);
  return { page, gatewayPaymentId: url.pathname.split('/').pop() };
}

export async function submitGatewayForm(agent, confirmationUrl, { card, action = 'pay', cardholder = 'IVAN ZOMBIEV' } = {}) {
  const url = new URL(confirmationUrl);
  const formAction = `${url.origin}${url.pathname}`;
  return agent.post(formAction, {
    card_number: card || CARDS.success,
    expiry: '12/30',
    cvc: '123',
    cardholder,
    action,
  });
}

export async function payOrder(env, agent, order, card) {
  const confirmationUrl = await startPayment(agent, order);
  if (!confirmationUrl.startsWith(env.gatewayUrl)) {
    throw new Error(`Expected gateway redirect, got: ${confirmationUrl}`);
  }
  const page = await openGatewayPage(agent, confirmationUrl);
  if (page.page.status !== 200) throw new Error(`Gateway page returned ${page.page.status}`);
  const submitted = await submitGatewayForm(agent, confirmationUrl, { card });
  if (submitted.status !== 303) throw new Error(`Gateway form returned ${submitted.status}`);
  return { confirmationUrl, gatewayPaymentId: page.gatewayPaymentId, returnLocation: submitted.location };
}

export async function fetchOrderStatus(agent, order) {
  const response = await agent.get(`/api/orders/${order.publicId}/status?token=${encodeURIComponent(order.token)}`);
  if (response.status !== 200) throw new Error(`Status API returned ${response.status}: ${response.text.slice(0, 200)}`);
  return response.json();
}

export function buildWebhookEvent({ id, type = 'payment.succeeded', status = 'succeeded', amountKopecks, currency = 'RUB', eventId, metadata = {} }) {
  const value = (amountKopecks / 100).toFixed(2);
  return {
    event_id: eventId || `evt_test_${Math.random().toString(36).slice(2, 10)}`,
    type,
    created_at: new Date().toISOString(),
    object: {
      id,
      status,
      paid: status === 'succeeded',
      amount: { value, currency },
      description: 'Тестовое событие',
      metadata,
      created_at: new Date().toISOString(),
      captured_at: status === 'succeeded' ? new Date().toISOString() : null,
      confirmation: { type: 'redirect', confirmation_url: 'http://127.0.0.1/checkout/fake' },
      error_code: status === 'canceled' ? 'test_canceled' : null,
      error_message: status === 'canceled' ? 'Тестовая отмена' : null,
      test: true,
    },
  };
}

export async function postSignedWebhook(env, rawBody, options = {}) {
  const { secret = EMULATOR_WEBHOOK_SECRET, timestamp = String(Math.floor(Date.now() / 1000)), eventId = null, headers = {} } = options;
  const finalHeaders = { 'Content-Type': 'application/json', ...headers };
  if (timestamp !== null) {
    finalHeaders['X-Timestamp'] = timestamp;
    const signature = Object.prototype.hasOwnProperty.call(options, 'signature')
      ? options.signature
      : signWebhook(secret, timestamp, rawBody);
    if (signature !== null) finalHeaders['X-Signature'] = signature;
  }
  if (eventId) finalHeaders['X-Event-Id'] = eventId;
  const response = await fetch(`${env.shopUrl}/api/payments/webhook`, { method: 'POST', headers: finalHeaders, body: rawBody });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: response.status, data, text };
}

export async function registerUser(agent, { email, password = 'zombie-pass-123', name = 'Тестер' }) {
  const page = await agent.get('/register');
  const csrf = extractCsrf(page.text);
  const created = await agent.post('/register', { _csrf: csrf, email, password, password2: password, name });
  if (created.status !== 302) throw new Error(`Register failed with ${created.status}: ${created.text.slice(0, 300)}`);
  return created;
}

export async function loginAdmin(agent) {
  const page = await agent.get('/admin/login');
  const csrf = extractCsrf(page.text);
  const logged = await agent.post('/admin/login', { _csrf: csrf, password: ADMIN_PASSWORD });
  if (logged.status !== 302) throw new Error(`Admin login failed with ${logged.status}`);
  return logged;
}

export async function loginUser(agent, { email, password = 'zombie-pass-123' }) {
  const page = await agent.get('/login');
  const csrf = extractCsrf(page.text);
  const logged = await agent.post('/login', { _csrf: csrf, email, password });
  if (logged.status !== 302) throw new Error(`User login failed with ${logged.status}`);
  return logged;
}

export function getProductBySlug(env, slug) {
  const product = env.rt.db.prepare('SELECT * FROM products WHERE slug = ?').get(slug);
  if (!product) throw new Error(`Product ${slug} not found in database`);
  const variants = env.rt.db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id').all(product.id);
  return { product, variants };
}

export function getOrderRow(env, publicId) {
  return env.rt.db.prepare('SELECT * FROM orders WHERE public_id = ?').get(publicId);
}
