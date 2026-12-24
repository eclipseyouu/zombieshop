import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(rootDir, '.env') });

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function createConfig(env = process.env) {
  const resolvePath = (p) => (path.isAbsolute(p) ? p : path.resolve(rootDir, p));
  const nodeEnv = env.NODE_ENV || 'development';
  const zombiePayUrl = (env.ZOMBIEPAY_URL || `http://localhost:${toInt(env.ZOMBIEPAY_PORT, 4000)}`).replace(/\/+$/, '');
  const appUrl = (env.APP_URL || `http://localhost:${toInt(env.PORT, 3000)}`).replace(/\/+$/, '');
  const testPaymentAmount = toInt(env.TEST_PAYMENT_AMOUNT, 1);

  return {
    rootDir,
    nodeEnv,
    isProduction: nodeEnv === 'production',
    port: toInt(env.PORT, 3000),
    appUrl,
    databasePath: resolvePath(env.DATABASE_PATH || './data/zombieshop.db'),
    sessionSecret: env.SESSION_SECRET || '',
    sessionTtlHours: toInt(env.SESSION_TTL_HOURS, 168),
    paymentProvider: (env.PAYMENT_PROVIDER || 'zombiepay').toLowerCase(),
    paymentMode: env.PAYMENT_MODE || 'test',
    paymentTimeoutMs: toInt(env.PAYMENT_TIMEOUT_MS, 8000),
    testPayment: {
      enabled: toBool(env.TEST_PAYMENT_ENABLED, false),
      amount: Math.max(1, testPaymentAmount)
    },
    zombiePay: {
      port: toInt(env.ZOMBIEPAY_PORT, 4000),
      url: zombiePayUrl,
      publicUrl: (env.ZOMBIEPAY_PUBLIC_URL || zombiePayUrl).replace(/\/+$/, ''),
      databasePath: resolvePath(env.ZOMBIEPAY_DATABASE_PATH || './data/zombiepay.db'),
      apiSecret: env.ZOMBIEPAY_API_SECRET || '',
      webhookSecret: env.ZOMBIEPAY_WEBHOOK_SECRET || '',
      webhookUrl: env.ZOMBIEPAY_WEBHOOK_URL || 'http://localhost:3000/api/webhooks/zombiepay',
      retryDelaysMs: (env.ZOMBIEPAY_RETRY_DELAYS_MS || '400,1500,4000,10000')
        .split(',').map((v) => toInt(v.trim(), 1000)).filter((v) => v >= 0),
      maxAttempts: toInt(env.ZOMBIEPAY_MAX_ATTEMPTS, 6),
      delayedMs: toInt(env.ZOMBIEPAY_DELAYED_MS, 3500),
      tokenTtlMinutes: toInt(env.ZOMBIEPAY_TOKEN_TTL_MINUTES, 60)
    },
    deliveryMode: (env.DELIVERY_MODE || 'demo').toLowerCase(),
    autoSeed: toBool(env.AUTO_SEED, true),
    orderReservationMinutes: toInt(env.ORDER_RESERVATION_MINUTES, 15),
    webhookToleranceSeconds: toInt(env.WEBHOOK_TOLERANCE_SECONDS, 300),
    indexingEnabled: toBool(env.INDEXING_ENABLED, false),
    docsPublic: toBool(env.DOCS_PUBLIC, false),
    yookassa: {
      shopId: env.YOOKASSA_SHOP_ID || '',
      secretKey: env.YOOKASSA_SECRET_KEY || '',
      apiUrl: (env.YOOKASSA_API_URL || 'https://api.yookassa.ru/v3').replace(/\/+$/, ''),
      returnUrl: env.YOOKASSA_RETURN_URL || `${appUrl}/payment/return`
    },
    supportEnabled: toBool(env.SUPPORT_ENABLED, true)
  };
}
