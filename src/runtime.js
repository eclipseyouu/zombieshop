import path from 'node:path';
import { fileURLToPath } from 'node:url';
import session from 'express-session';
import { openDb } from './db.js';
import { createUsersStore } from './store/users.js';
import { createProductsStore } from './store/products.js';
import { createOrdersStore } from './store/orders.js';
import { createReviewsStore } from './store/reviews.js';
import { createFavoritesStore } from './store/favorites.js';
import { createPromosStore } from './store/promos.js';
import { createReturnsStore } from './store/returns.js';
import { createChatStore } from './store/chat.js';
import { createPaymentService } from './services/payments.js';
import { createEmulatorAdapter } from './payments/adapters/emulator.js';
import { createYooKassaAdapter } from './payments/adapters/yookassa.js';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 3000);
  const provider = String(env.PAYMENT_PROVIDER || 'emulator').trim().toLowerCase();
  return {
    port,
    baseUrl: env.BASE_URL || `http://localhost:${port}`,
    databasePath: env.DATABASE_PATH || './data/shop.db',
    sessionSecret: env.SESSION_SECRET || 'zombieshop-dev-secret-change-me',
    adminPassword: env.ADMIN_PASSWORD || 'zombie-admin',
    provider,
    emulator: {
      baseUrl: env.EMULATOR_BASE_URL || 'http://localhost:4000',
      apiKey: env.EMULATOR_API_KEY || 'zshop_emulator_key',
      webhookSecret: env.EMULATOR_WEBHOOK_SECRET || 'zshop_emulator_secret',
    },
    yookassa: {
      shopId: env.YOOKASSA_SHOP_ID || '',
      secretKey: env.YOOKASSA_SECRET_KEY || '',
      baseUrl: env.YOOKASSA_BASE_URL || 'https://api.yookassa.ru/v3',
    },
  };
}

export function buildAdapter(config) {
  if (config.provider === 'yookassa') {
    return createYooKassaAdapter({
      shopId: config.yookassa.shopId,
      secretKey: config.yookassa.secretKey,
      baseUrl: config.yookassa.baseUrl,
    });
  }
  if (config.provider !== 'emulator') {
    throw new Error(`Неизвестный PAYMENT_PROVIDER: ${config.provider}. Допустимо: emulator, yookassa`);
  }
  return createEmulatorAdapter({
    baseUrl: config.emulator.baseUrl,
    apiKey: config.emulator.apiKey,
    webhookSecret: config.emulator.webhookSecret,
  });
}

export function createRuntime(config, { adapter: adapterOverride = null, db: dbOverride = null } = {}) {
  const db = dbOverride || openDb(config.databasePath);
  const adapter = adapterOverride || buildAdapter(config);
  const payments = createPaymentService({ db, adapter, baseUrl: config.baseUrl });
  return {
    config,
    db,
    adapter,
    payments,
    users: createUsersStore(db),
    products: createProductsStore(db),
    orders: createOrdersStore(db),
    reviews: createReviewsStore(db),
    favorites: createFavoritesStore(db),
    promos: createPromosStore(db),
    returns: createReturnsStore(db),
    chat: createChatStore(db),
  };
}

export function createSqliteSessionStore(db) {
  const getStmt = db.prepare('SELECT sess, expire FROM sessions WHERE sid = :sid');
  const upsertStmt = db.prepare(`
    INSERT INTO sessions (sid, sess, expire) VALUES (:sid, :sess, :expire)
    ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire
  `);
  const expireStmt = db.prepare('UPDATE sessions SET expire = :expire WHERE sid = :sid');
  const deleteStmt = db.prepare('DELETE FROM sessions WHERE sid = :sid');
  const cleanupStmt = db.prepare('DELETE FROM sessions WHERE expire < :now');
  const defaultTtl = 7 * 24 * 3600 * 1000;
  let lastCleanup = 0;

  function expiryOf(sess) {
    const expires = sess && sess.cookie && sess.cookie.expires;
    if (expires) return new Date(expires).getTime();
    return Date.now() + defaultTtl;
  }

  return new (class SqliteSessionStore extends session.Store {
    get(sid, callback) {
      try {
        const row = getStmt.get({ sid });
        if (!row) { callback(null, null); return; }
        if (Number(row.expire) < Date.now()) {
          deleteStmt.run({ sid });
          callback(null, null);
          return;
        }
        callback(null, JSON.parse(row.sess));
      } catch (error) {
        callback(error);
      }
    }

    set(sid, sess, callback) {
      try {
        upsertStmt.run({ sid, sess: JSON.stringify(sess), expire: expiryOf(sess) });
        if (Date.now() - lastCleanup > 3600 * 1000) {
          lastCleanup = Date.now();
          cleanupStmt.run({ now: Date.now() });
        }
        if (callback) callback(null);
      } catch (error) {
        if (callback) callback(error);
      }
    }

    destroy(sid, callback) {
      try {
        deleteStmt.run({ sid });
        if (callback) callback(null);
      } catch (error) {
        if (callback) callback(error);
      }
    }

    touch(sid, sess, callback) {
      try {
        expireStmt.run({ sid, expire: expiryOf(sess) });
        if (callback) callback(null);
      } catch (error) {
        if (callback) callback(error);
      }
    }
  })();
}
