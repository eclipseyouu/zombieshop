import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { marked } from 'marked';
import { rootDir } from '../config.js';
import { AppError } from '../utils/errors.js';
import { sanitizeText } from '../utils/validation.js';

export const DOC_PAGES = [
  { slug: 'user-guide', title: 'Руководство покупателя', description: 'Как выбрать товар, оплатить заказ, получить код и оформить возврат.', file: 'user-guide.md' },
  { slug: 'admin-guide', title: 'Руководство администратора', description: 'Управление каталогом, заказами, возвратами, складом ключей и поддержкой.', file: 'admin-guide.md' },
  { slug: 'architecture', title: 'Архитектура', description: 'Устройство ZombieShop и ZombiePay, схема данных и ключевые проектные решения.', file: 'architecture.md' },
  { slug: 'api', title: 'API и интеграция', description: 'Маршруты магазина, API ZombiePay, идемпотентность и webhook-подпись.', file: 'api.md' },
  { slug: 'security', title: 'Безопасность', description: 'Аутентификация, CSRF, проверка webhook, защита от подмены платежа.', file: 'security.md' },
  { slug: 'testing', title: 'Тестирование', description: 'Как устроены автоматические тесты и ручные сценарии проверки.', file: 'testing.md' },
  { slug: 'deployment', title: 'Запуск и эксплуатация', description: 'Переменные окружения, скрипты запуска, резервное копирование и диагностика.', file: 'deployment.md' },
  { slug: 'requirements', title: 'Требования', description: 'Назначение проекта, функциональные и нефункциональные требования, критерии приёмки.', file: 'requirements.md' },
  { slug: 'installation', title: 'Установка', description: 'Быстрый старт, требования к окружению, настройка и типовые проблемы.', file: 'installation.md' },
  { slug: 'database', title: 'База данных', description: 'Схема таблиц магазина и шлюза, связи, ограничения и ER-диаграммы.', file: 'database.md' },
  { slug: 'payment-integration', title: 'Интеграция платежей', description: 'Полный путь оплаты: заказ, платёж, webhook, сверка, выдача и возврат.', file: 'payment-integration.md' },
  { slug: 'zombiepay', title: 'ZombiePay', description: 'Устройство тестового шлюза, мерчант-API, сценарии и повторная доставка webhook.', file: 'zombiepay.md' },
  { slug: 'debugging', title: 'Отладка', description: 'Реальные дефекты, найденные при разработке, их причины и исправления.', file: 'debugging.md' },
  { slug: 'test-protocol', title: 'Протокол тестирования', description: 'Полный протокол автотестов и браузерных проверок с результатами.', file: 'test-protocol.md' }
];

function xmlEscape(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function makeCatalogUrlBuilder(rawQuery) {
  const base = {};
  if (rawQuery.category && rawQuery.category !== 'all') base.category = String(rawQuery.category);
  if (rawQuery.q) base.q = String(rawQuery.q);
  if (rawQuery.minPrice) base.minPrice = String(rawQuery.minPrice);
  if (rawQuery.maxPrice) base.maxPrice = String(rawQuery.maxPrice);
  if (rawQuery.sort && rawQuery.sort !== 'popular') base.sort = String(rawQuery.sort);
  if (['1', 'true', 'on'].includes(String(rawQuery.inStock || ''))) base.inStock = '1';
  if (['1', 'true', 'on'].includes(String(rawQuery.discount || ''))) base.discount = '1';

  return (overrides = {}) => {
    const merged = { ...base, ...overrides };
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(merged)) {
      if (value === null || value === undefined || value === '' || value === false) continue;
      if (key === 'page' && Number(value) <= 1) continue;
      if (key === 'sort' && value === 'popular') continue;
      if (key === 'category' && value === 'all') continue;
      params.set(key, String(value));
    }
    const qs = params.toString();
    return `/catalog${qs ? `?${qs}` : ''}`;
  };
}

export function createPagesRouter({ services, config }) {
  const router = express.Router();
  const { products, productRepo, reviews, favorites, orders, cartService, supportService, userRepo, sessionsRepo, orderRepo } = services;

  router.get('/', (req, res) => {
    if (req.query.q) return res.redirect(`/catalog?q=${encodeURIComponent(String(req.query.q))}`);
    const hits = products.listHits(8);
    const fresh = products.listNew(4);
    const categories = products.listCategories();
    const favIds = favorites.listIds(req);
    return res.render('index', {
      title: 'ZombieShop — цифровые подписки и коды с мгновенной выдачей',
      metaDescription: 'ZombieShop — учебный цифровой магазин: подписки на ИИ-сервисы, музыку, игры и сервисы для работы. Мгновенная выдача кодов после оплаты через ZombiePay.',
      hits,
      fresh,
      categories,
      favIds,
      pageClass: 'page-home'
    });
  });

  router.get('/catalog', (req, res) => {
    const catalog = products.listCatalog(req.query);
    const favIds = favorites.listIds(req);
    const titleParts = [];
    if (catalog.filters.q) titleParts.push(`Поиск: ${catalog.filters.q}`);
    if (catalog.selectedCategory) titleParts.push(catalog.selectedCategory.name);
    const title = `${titleParts.length ? titleParts.join(' — ') : 'Каталог цифровых товаров'} | ZombieShop`;
    const metaDescription = catalog.selectedCategory
      ? `${catalog.selectedCategory.name}: ${catalog.selectedCategory.description} Купить цифровые товары с мгновенной выдачей в ZombieShop.`
      : 'Каталог цифровых товаров ZombieShop: ИИ-подписки, музыка, игры, сервисы для творчества и работы.';
    const buildUrl = makeCatalogUrlBuilder(req.query);
    res.render('catalog', {
      title,
      metaDescription,
      catalog,
      favIds,
      buildUrl,
      pageClass: 'page-catalog'
    });
  });

  router.get('/product/:slug', (req, res) => {
    const detail = products.getProductDetail(req.params.slug);
    const reviewData = reviews.listPublic(detail.product.id);
    const canReview = req.user ? reviews.canReview(req.user.id, detail.product.id) : { canReview: false, reason: 'AUTH_REQUIRED' };
    const selectedVariantId = Number(req.query.variant) || detail.defaultVariantId;
    const selectedVariant = detail.variants.find((v) => v.id === selectedVariantId) || detail.variants[0] || null;
    const favIds = favorites.listIds(req);
    res.render('product', {
      title: `${detail.product.name} — купить в ZombieShop`,
      metaDescription: detail.product.short_description,
      product: detail.product,
      variants: detail.variants,
      similar: detail.similar,
      category: detail.category,
      reviewData,
      canReview,
      selectedVariant,
      favIds,
      pageClass: 'page-product'
    });
  });

  router.post('/product/:slug/reviews', (req, res, next) => {
    const detail = products.getProductDetail(req.params.slug);
    if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(`/product/${detail.product.slug}#reviews`)}`);
    try {
      reviews.create(req.user.id, detail.product.id, { rating: req.body?.rating, text: req.body?.text });
      res.cookie('zmb_flash', encodeURIComponent(JSON.stringify([{ type: 'success', message: 'Спасибо! Отзыв опубликован.' }])), {
        httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 1000
      });
      return res.redirect(`/product/${detail.product.slug}#reviews`);
    } catch (error) {
      if (error instanceof AppError) {
        res.cookie('zmb_flash', encodeURIComponent(JSON.stringify([{ type: 'error', message: error.message }])), {
          httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 1000
        });
        return res.redirect(`/product/${detail.product.slug}#reviews`);
      }
      return next(error);
    }
  });

  router.get('/favorites', (req, res) => {
    const ids = favorites.listIds(req);
    const rows = ids.map((id) => productRepo.getById(id)).filter((p) => p && p.is_active);
    const items = products.buildCards(rows);
    res.render('favorites', {
      title: 'Избранное — ZombieShop',
      metaDescription: 'Избранные цифровые товары в ZombieShop.',
      items,
      favIds: ids,
      pageClass: 'page-favorites'
    });
  });

  router.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    if (config.indexingEnabled) {
      res.send([
        'User-agent: *',
        'Allow: /',
        'Disallow: /admin',
        'Disallow: /account',
        'Disallow: /cart',
        'Disallow: /checkout',
        'Disallow: /order/',
        'Disallow: /payment/',
        'Disallow: /api/',
        'Disallow: /support',
        '',
        `Sitemap: ${config.appUrl}/sitemap.xml`,
        ''
      ].join('\n'));
    } else {
      res.send('User-agent: *\nDisallow: /\n');
    }
  });

  router.get('/sitemap.xml', (req, res) => {
    res.type('application/xml');
    const urls = [
      { loc: `${config.appUrl}/`, changefreq: 'daily', priority: '1.0' },
      { loc: `${config.appUrl}/catalog`, changefreq: 'daily', priority: '0.9' },
      ...products.listCategories().map((c) => ({ loc: `${config.appUrl}/catalog?category=${encodeURIComponent(c.slug)}`, changefreq: 'weekly', priority: '0.7' })),
      ...(config.docsPublic ? [{ loc: `${config.appUrl}/docs`, changefreq: 'weekly', priority: '0.5' }] : [])
    ];
    if (config.indexingEnabled) {
      const productRows = services.db.prepare('SELECT slug, updated_at FROM products WHERE is_active = 1 ORDER BY sort_order, id').all();
      for (const row of productRows) {
        urls.push({
          loc: `${config.appUrl}/product/${encodeURIComponent(row.slug)}`,
          lastmod: String(row.updated_at || '').slice(0, 10) || undefined,
          changefreq: 'weekly',
          priority: '0.8'
        });
      }
    }
    const body = urls.map((u) => [
      '  <url>',
      `    <loc>${xmlEscape(u.loc)}</loc>`,
      ...(u.lastmod ? [`    <lastmod>${xmlEscape(u.lastmod)}</lastmod>`] : []),
      `    <changefreq>${u.changefreq}</changefreq>`,
      `    <priority>${u.priority}</priority>`,
      '  </url>'
    ].join('\n')).join('\n');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`);
  });

  router.get('/docs', (req, res, next) => {
    if (!config.docsPublic) return next(new AppError('DOCS_DISABLED', 'Документация отключена', 404));
    return res.render('docs/index', {
      title: 'Документация — ZombieShop',
      metaDescription: 'Документация проекта ZombieShop: руководство покупателя, архитектура, API, тестирование и эксплуатация.',
      pages: DOC_PAGES,
      pageClass: 'page-docs'
    });
  });

  router.get('/docs/:slug', (req, res, next) => {
    if (!config.docsPublic) return next(new AppError('DOCS_DISABLED', 'Документация отключена', 404));
    const page = DOC_PAGES.find((p) => p.slug === req.params.slug);
    if (!page) return next(new AppError('DOC_NOT_FOUND', 'Страница документации не найдена', 404));
    const filePath = path.join(rootDir, 'docs', page.file);
    if (!fs.existsSync(filePath)) return next(new AppError('DOC_NOT_FOUND', 'Файл документации не найден', 404));
    const markdown = fs.readFileSync(filePath, 'utf8');
    const html = marked.parse(markdown);
    return res.render('docs/page', {
      title: `${page.title} — документация ZombieShop`,
      metaDescription: page.description,
      pages: DOC_PAGES,
      currentDoc: page,
      contentHtml: html,
      pageClass: 'page-docs'
    });
  });

  return router;
}

export function createHealthHandler({ db, config }) {
  return (req, res) => {
    let dbOk = false;
    try {
      db.prepare('SELECT 1').get();
      dbOk = true;
    } catch {
      dbOk = false;
    }
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      service: 'zombieshop',
      database: dbOk ? 'ok' : 'error',
      payment_provider: config.paymentProvider,
      timestamp: new Date().toISOString()
    });
  };
}

export { sanitizeText };
