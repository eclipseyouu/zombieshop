import net from 'node:net';
import crypto from 'node:crypto';
import request from 'supertest';
import { createConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/database/connection.js';
import { migrate } from '../src/database/migrate.js';
import { seed } from '../src/database/seed.js';
import { hashPassword } from '../src/utils/crypto.js';
import { createGatewayApp } from '../zombiepay/app.js';

export const silentLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child() { return this; }
};

export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export async function createTestStack({ gateway = true, env = {} } = {}) {
  const shopPort = gateway ? await getFreePort() : 0;
  const gwPort = gateway ? await getFreePort() : 0;
  const config = createConfig({
    NODE_ENV: 'test',
    PORT: String(shopPort),
    APP_URL: `http://127.0.0.1:${shopPort}`,
    DATABASE_PATH: './data/unused-test.db',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    SESSION_TTL_HOURS: '24',
    PAYMENT_PROVIDER: 'zombiepay',
    PAYMENT_MODE: 'test',
    PAYMENT_TIMEOUT_MS: '4000',
    ZOMBIEPAY_PORT: String(gwPort),
    ZOMBIEPAY_URL: `http://127.0.0.1:${gwPort}`,
    ZOMBIEPAY_PUBLIC_URL: `http://127.0.0.1:${gwPort}`,
    ZOMBIEPAY_WEBHOOK_URL: `http://127.0.0.1:${shopPort}/api/webhooks/zombiepay`,
    ZOMBIEPAY_API_SECRET: 'test-api-secret',
    ZOMBIEPAY_WEBHOOK_SECRET: 'test-webhook-secret',
    ZOMBIEPAY_RETRY_DELAYS_MS: '80,150,250',
    ZOMBIEPAY_MAX_ATTEMPTS: '5',
    ZOMBIEPAY_DELAYED_MS: '150',
    DELIVERY_MODE: 'demo',
    AUTO_SEED: 'true',
    ORDER_RESERVATION_MINUTES: '15',
    WEBHOOK_TOLERANCE_SECONDS: '300',
    INDEXING_ENABLED: 'true',
    DOCS_PUBLIC: 'false',
    SUPPORT_ENABLED: 'true',
    ...env
  });

  const shopDb = openDatabase(':memory:');
  migrate(shopDb);
  seed(shopDb);
  const logger = process.env.TEST_DEBUG
    ? { info() {}, warn: console.warn, error: console.error, debug() {}, child() { return this; } }
    : silentLogger;
  const { app, services } = createApp({ config, db: shopDb, logger });

  let gatewayApp = null;
  let gatewayServer = null;
  let stopWorker = null;
  let gatewayDb = null;
  if (gateway) {
    gatewayApp = createGatewayApp({ config, dbPath: ':memory:', logger });
    gatewayDb = gatewayApp.db;
    stopWorker = gatewayApp.service.startWorker(40);
    await new Promise((resolve) => { gatewayServer = gatewayApp.app.listen(gwPort, '127.0.0.1', resolve); });
  }

  const shopServer = await new Promise((resolve) => {
    const server = app.listen(shopPort, '127.0.0.1', () => resolve(server));
  });
  const actualShopPort = shopServer.address().port;
  const actualGwPort = gatewayServer ? gatewayServer.address().port : null;

  async function close() {
    if (stopWorker) stopWorker();
    await new Promise((resolve) => shopServer.close(resolve));
    if (gatewayServer) await new Promise((resolve) => gatewayServer.close(resolve));
    try { shopDb.close(); } catch { /* ignore */ }
    try { gatewayDb?.close(); } catch { /* ignore */ }
  }

  return {
    app,
    services,
    config,
    db: shopDb,
    gatewayApp,
    gatewayService: gatewayApp?.service || null,
    shopBase: `http://127.0.0.1:${actualShopPort}`,
    gwBase: actualGwPort ? `http://127.0.0.1:${actualGwPort}` : null,
    close
  };
}

export function newAgent(app) {
  return request.agent(app);
}

export function extractCsrf(html) {
  const match = /name="csrf-token" content="([^"]+)"/.exec(String(html || ''));
  if (!match) throw new Error('CSRF meta tag not found');
  return match[1];
}

export async function csrfFor(agent, path = '/') {
  const res = await agent.get(path);
  if (res.status >= 400) throw new Error(`GET ${path} failed with ${res.status}`);
  return extractCsrf(res.text);
}

export async function registerUser(agent, { name = 'Test User', email, password = 'Passw0rd123' } = {}) {
  const mail = email || `user_${crypto.randomUUID()}@example.com`;
  const csrf = await csrfFor(agent, '/register');
  const res = await agent.post('/register').type('form').send({
    _csrf: csrf,
    name,
    email: mail,
    password,
    confirmPassword: password,
    acceptTerms: 'on'
  });
  if (res.status !== 302) throw new Error(`register failed: ${res.status} ${res.text.slice(0, 300)}`);
  return { email: mail, password, csrf: await csrfFor(agent, '/') };
}

export async function loginUser(agent, email, password) {
  const csrf = await csrfFor(agent, '/login');
  const res = await agent.post('/login').type('form').send({ _csrf: csrf, email, password });
  if (res.status !== 302) throw new Error(`login failed: ${res.status} ${res.text.slice(0, 300)}`);
  return { csrf: await csrfFor(agent, '/') };
}

export function createAdminUser(services, { email = 'admin@test.local', password = 'AdminPassw0rd1', name = 'Admin' } = {}) {
  const user = services.userRepo.create({ name, email, passwordHash: hashPassword(password), role: 'admin' });
  return { user, email, password };
}

export async function loginAdmin(agent, services) {
  const account = createAdminUser(services);
  const { csrf } = await loginUser(agent, account.email, account.password);
  return { ...account, csrf };
}

export async function addToCart(agent, csrf, variantId = 1, quantity = 1) {
  const res = await agent.post('/api/cart/items')
    .set('X-CSRF-Token', csrf)
    .send({ variantId, quantity });
  if (res.status !== 200 && res.status !== 201) throw new Error(`addToCart failed: ${res.status} ${res.text}`);
  return res.body;
}

export async function placeOrder(agent, csrf, { email = 'buyer@example.com', customerName = 'Buyer' } = {}) {
  const res = await agent.post('/api/orders')
    .set('X-CSRF-Token', csrf)
    .set('Idempotency-Key', crypto.randomUUID())
    .send({ email, customerName });
  if (res.status !== 200 && res.status !== 201) throw new Error(`placeOrder failed: ${res.status} ${res.text}`);
  return res.body;
}

export async function startPayment(agent, csrf, publicId) {
  const res = await agent.post(`/api/orders/${publicId}/pay`)
    .set('X-CSRF-Token', csrf)
    .send({});
  if (res.status !== 200) throw new Error(`startPayment failed: ${res.status} ${res.text}`);
  return res.body;
}

export async function gatewayScenario(stack, confirmationUrl, scenario = 'success') {
  const token = String(confirmationUrl || '').split('/checkout/')[1];
  if (!token) throw new Error(`Cannot parse checkout token from ${confirmationUrl}`);
  const response = await fetch(`${stack.gwBase}/checkout/${token}/pay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario })
  });
  const json = await response.json();
  return { statusCode: response.status, body: json, token };
}

export async function payOrderScenario(stack, agent, csrf, publicId, scenario = 'success') {
  const pay = await startPayment(agent, csrf, publicId);
  const result = await gatewayScenario(stack, pay.redirect_url || pay.confirmation_url, scenario);
  return { pay, ...result };
}

export async function waitFor(check, { timeout = 6000, interval = 40, label = 'condition' } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`Timed out waiting for ${label} (last=${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

export function orderByPublicId(stack, publicId) {
  return stack.services.ordersRepo.findByPublicId(publicId);
}

export async function createPaidGuestOrder(stack, agent, csrf, { variantId = 1, scenario = 'success', quantity = 1 } = {}) {
  await addToCart(agent, csrf, variantId, quantity);
  const created = await placeOrder(agent, csrf, { email: 'buyer@example.com', customerName: 'Buyer' });
  const publicId = created.order.public_id;
  await payOrderScenario(stack, agent, csrf, publicId, scenario);
  await waitFor(() => {
    const order = orderByPublicId(stack, publicId);
    return order && ['fulfilled', 'failed', 'cancelled', 'expired'].includes(order.status) ? order : null;
  }, { label: `order ${publicId} terminal status` });
  return { publicId, created };
}

export function signWebhookPayload(secret, rawBody, timestamp = String(Math.floor(Date.now() / 1000))) {
  return {
    'x-zombiepay-signature': crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex'),
    'x-zombiepay-timestamp': timestamp
  };
}
