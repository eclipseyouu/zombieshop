import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, transaction, nowIso } from './db.js';
import { categories, products, promoSeed, demoUsers, demoPassword, reviewTexts } from './seed-data.js';
import { hashPassword } from './lib/passwords.js';
import { generateKeyCode, generateOrderPublicId, generateToken } from './lib/codes.js';

const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();

function seedCatalog(db) {
  const catIds = {};
  const insCat = db.prepare('INSERT INTO categories (slug, name, description, icon, accent, sort_order) VALUES (:slug, :name, :description, :icon, :accent, :sortOrder)');
  categories.forEach((c, i) => {
    catIds[c.slug] = Number(insCat.run({ slug: c.slug, name: c.name, description: c.description, icon: c.icon, accent: c.accent, sortOrder: i }).lastInsertRowid);
  });

  const insProd = db.prepare('INSERT INTO products (slug, category_id, title, tagline, description, what_you_get, how_to_get, cover, badge, sales_count, is_active, created_at) VALUES (:slug, :categoryId, :title, :tagline, :description, :whatYouGet, :howToGet, :cover, :badge, :salesCount, 1, :createdAt)');
  const insVar = db.prepare('INSERT INTO product_variants (product_id, label, price_kopecks, old_price_kopecks, stock, sort_order) VALUES (:productId, :label, :price, :oldPrice, :stock, :sortOrder)');
  const result = [];
  products.forEach((prod, idx) => {
    const createdAt = daysAgo(120 - idx * 4);
    const info = insProd.run({
      slug: prod.slug, categoryId: catIds[prod.category], title: prod.title, tagline: prod.tagline,
      description: prod.description, whatYouGet: JSON.stringify(prod.whatYouGet), howToGet: JSON.stringify(prod.howToGet),
      cover: prod.cover, badge: prod.badge || null, salesCount: prod.salesCount, createdAt,
    });
    const productId = Number(info.lastInsertRowid);
    const variants = prod.variants.map((v, vi) => {
      const r = insVar.run({ productId, label: v.label, price: v.priceKopecks, oldPrice: v.oldPriceKopecks || null, stock: v.stock, sortOrder: vi });
      return { id: Number(r.lastInsertRowid), ...v };
    });
    result.push({ id: productId, ...prod, variants });
  });

  const insPromo = db.prepare('INSERT INTO promo_codes (code, discount_type, value, min_amount_kopecks, max_uses, used_count, valid_until, is_active, created_at) VALUES (:code, :discountType, :value, :minAmount, :maxUses, 0, :validUntil, :isActive, :createdAt)');
  promoSeed.forEach((promo) => insPromo.run({
    code: promo.code, discountType: promo.discountType, value: promo.value, minAmount: promo.minAmountKopecks,
    maxUses: promo.maxUses, validUntil: promo.validUntil, isActive: promo.isActive, createdAt: nowIso(),
  }));
  return result;
}

function seedDemo(db, seededProducts) {
  const { hash, salt } = hashPassword(demoPassword);
  const insUser = db.prepare('INSERT INTO users (email, password_hash, password_salt, name, created_at) VALUES (:email, :hash, :salt, :name, :createdAt)');
  const users = demoUsers.map((u, i) => {
    const r = insUser.run({ email: u.email, hash, salt, name: u.name, createdAt: daysAgo(90 - i * 5) });
    return { id: Number(r.lastInsertRowid), ...u };
  });

  const insOrder = db.prepare('INSERT INTO orders (public_id, user_id, customer_email, customer_name, subtotal_kopecks, discount_kopecks, total_kopecks, status, access_token, created_at, updated_at, paid_at) VALUES (:publicId, :userId, :email, :name, :total, 0, :total, :status, :token, :createdAt, :updatedAt, :paidAt)');
  const insItem = db.prepare('INSERT INTO order_items (order_id, product_id, variant_id, title, variant_label, cover, unit_price_kopecks, qty, total_kopecks) VALUES (:orderId, :productId, :variantId, :title, :variantLabel, :cover, :unitPrice, 1, :total)');
  const insKey = db.prepare('INSERT INTO order_item_keys (order_item_id, code, created_at) VALUES (:itemId, :code, :createdAt)');
  const insReview = db.prepare('INSERT INTO reviews (product_id, user_id, order_id, rating, text, status, created_at) VALUES (:productId, :userId, :orderId, :rating, :text, :status, :createdAt)');

  let orderSeq = 1;
  let textCursor = 0;
  seededProducts.forEach((prod, idx) => {
    const count = 2 + (idx % 3);
    for (let j = 0; j < count; j += 1) {
      const user = users[(idx + j) % users.length];
      const variant = prod.variants[0];
      const [text, rating] = reviewTexts[textCursor % reviewTexts.length];
      textCursor += 1;
      const created = daysAgo(60 - ((idx * 3 + j) % 55));
      const publicId = 'ZM-SEED-' + String(orderSeq).padStart(4, '0');
      orderSeq += 1;
      const order = insOrder.run({
        publicId, userId: user.id, email: user.email, name: user.name, total: variant.priceKopecks,
        status: 'paid', token: generateToken(12), createdAt: created, updatedAt: created, paidAt: created,
      });
      const orderId = Number(order.lastInsertRowid);
      const item = insItem.run({
        orderId, productId: prod.id, variantId: variant.id, title: prod.title, variantLabel: variant.label,
        cover: prod.cover, unitPrice: variant.priceKopecks, total: variant.priceKopecks,
      });
      insKey.run({ itemId: Number(item.lastInsertRowid), code: generateKeyCode(), createdAt: created });
      insReview.run({ productId: prod.id, userId: user.id, orderId, rating, text, status: 'published', createdAt: created });
    }
  });
}

export function seedDatabase(db, { withDemo = true } = {}) {
  const existing = db.prepare('SELECT COUNT(*) AS c FROM products').get();
  if (Number(existing.c) > 0) return { seeded: false };
  transaction(db, () => {
    const seededProducts = seedCatalog(db);
    if (withDemo) seedDemo(db, seededProducts);
  });
  return { seeded: true };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dbPath = process.env.DATABASE_PATH || './data/shop.db';
  const db = openDb(dbPath);
  const res = seedDatabase(db);
  console.log(res.seeded ? 'ZombieShop: база заполнена (' + dbPath + ')' : 'ZombieShop: данные уже есть, пропускаю');
  db.close();
}
