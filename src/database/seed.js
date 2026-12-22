import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, nowIso } from './connection.js';
import { migrate } from './migrate.js';
import { normalizeSearch } from '../utils/validation.js';

export const CATEGORIES = [
  { slug: 'ai', name: 'ИИ-подписки', icon: 'brain-circuit', color: '#b5f643', description: 'Нейросети и ИИ-помощники для учёбы, работы и творчества.' },
  { slug: 'music', name: 'Музыка и видео', icon: 'headphones', color: '#c29aff', description: 'Музыка, видео и развлекательные подписки.' },
  { slug: 'games', name: 'Игры и Steam', icon: 'gamepad-2', color: '#73b9ff', description: 'Игровые подписки, внутриигровые бонусы и подарочные карты.' },
  { slug: 'work', name: 'Творчество', icon: 'pen-tool', color: '#ffac72', description: 'Инструменты для дизайна, монтажа, текста и совместной работы.' },
  { slug: 'other', name: 'Разное', icon: 'gift', color: '#ff8fb6', description: 'Мессенджеры, сертификаты и другие цифровые товары.' }
];

const MONTHS = [
  { months: 1, title: '1 месяц', coef: 1.0 },
  { months: 3, title: '3 месяца', coef: 0.96 },
  { months: 6, title: '6 месяцев', coef: 0.92 },
  { months: 12, title: '12 месяцев', coef: 0.85 }
];

const DEMO_NOTE = 'В учебном режиме вы получите демонстрационный код ZombieShop: он показывает механику выдачи, но не активирует сторонний сервис.';

function product(def) {
  return {
    activation: `1. После подтверждения оплаты откройте страницу заказа. 2. Скопируйте код вида ZMB-XXXX-XXXX-XXXX. 3. Сохраните его в личном кабинете. ${DEMO_NOTE}`,
    included: 'Один уникальный цифровой код на каждый экземпляр товара, инструкция по получению и сохранение заказа в истории покупок.',
    ...def
  };
}

export const PRODUCTS = [
  product({
    slug: 'chatgpt-plus', category: 'ai', name: 'ChatGPT Plus', brandKey: 'openai', brandMark: 'GPT',
    color1: '#075b4d', color2: '#13a17f', basePrice: 2190, isHit: 1,
    short: 'ИИ-помощник для учёбы, работы, анализа информации и творческих задач.',
    description: 'ChatGPT Plus — расширенный тариф популярного ИИ-ассистента. Помогает разбирать учебные материалы, готовить черновики текстов, объяснять код и структурировать идеи. В каталоге ZombieShop представлены варианты на 1, 3, 6 и 12 месяцев.',
    keywords: 'чат gpt openai нейросеть искусственный интеллект подписка'
  }),
  product({
    slug: 'claude-pro', category: 'ai', name: 'Claude Pro', brandKey: 'anthropic', brandMark: '✳',
    color1: '#843c25', color2: '#df835c', basePrice: 2190, isHit: 1,
    short: 'ИИ-сервис для работы с текстами, документами и программным кодом.',
    description: 'Claude Pro — тариф ИИ-помощника от Anthropic для вдумчивой работы с длинными текстами, документами и кодом. Подходит для конспектов, редактуры, анализа требований и объяснения сложных тем простыми словами.',
    keywords: 'клод anthropic нейросеть тексты код'
  }),
  product({
    slug: 'claude-max-5x', category: 'ai', name: 'Claude Max 5x', brandKey: 'anthropic', brandMark: '✳',
    color1: '#48241c', color2: '#b96b45', basePrice: 11900,
    short: 'Расширенный тариф Claude для интенсивной работы с ИИ.',
    description: 'Claude Max 5x — расширенный тариф для тех, кто много работает с ИИ: большие объёмы переписки, сложные задачи и длинные документы. В учебном каталоге доступны сроки от 1 до 12 месяцев.',
    keywords: 'клод максимум anthropic нейросеть'
  }),
  product({
    slug: 'gemini-ai-pro', category: 'ai', name: 'Gemini AI Pro', brandKey: 'googlegemini', brandMark: '✦',
    color1: '#2440a1', color2: '#b764e8', basePrice: 1690, isNew: 1,
    short: 'Мультимодальный ИИ-помощник для работы и творчества.',
    description: 'Gemini AI Pro — тариф мультимодального ИИ-помощника Google. Работает с текстом, изображениями и идеями: помогает учиться, готовить презентации и исследовать новые темы.',
    keywords: 'джемини google гугл нейросеть'
  }),
  product({
    slug: 'midjourney-standard', category: 'ai', name: 'Midjourney Standard', brandKey: '', brandMark: 'MJ',
    color1: '#31404b', color2: '#91a7b5', basePrice: 2890, isNew: 1,
    short: 'Создание визуальных концепций и иллюстраций с помощью ИИ.',
    description: 'Midjourney Standard — тариф генеративного сервиса для создания иллюстраций, концепт-артов и визуальных идей по текстовому описанию. Подходит для дизайнеров, авторов проектов и всех, кто экспериментирует с визуалом.',
    keywords: 'миджорни изображения арт генерация картинки'
  }),
  product({
    slug: 'perplexity-pro', category: 'ai', name: 'Perplexity Pro', brandKey: 'perplexity', brandMark: 'P',
    color1: '#123d42', color2: '#2d9596', basePrice: 1490,
    short: 'Инструмент для поиска информации и исследования источников.',
    description: 'Perplexity Pro — ИИ-поисковик, который отвечает на вопросы и приводит ссылки на источники. Удобен для учебных рефератов, обзоров и быстрой проверки фактов.',
    keywords: 'перплексити поиск источники исследования'
  }),
  product({
    slug: 'cursor-pro', category: 'ai', name: 'Cursor Pro', brandKey: 'cursor', brandMark: '◩',
    color1: '#15191e', color2: '#59616c', basePrice: 1890, isNew: 1,
    short: 'Редактор программного кода с интегрированными ИИ-инструментами.',
    description: 'Cursor Pro — редактор кода, построенный вокруг ИИ-подсказок: объяснение фрагментов, рефакторинг и генерация кода по описанию. Помогает быстрее разбираться в учебных проектах.',
    keywords: 'курсор редактор код разработка ide'
  }),
  product({
    slug: 'github-copilot', category: 'ai', name: 'GitHub Copilot', brandKey: 'githubcopilot', brandMark: 'GH',
    color1: '#292154', color2: '#8855e4', basePrice: 890,
    short: 'ИИ-помощник для написания кода и повседневной разработки.',
    description: 'GitHub Copilot — ИИ-ассистент для программистов. Подсказывает фрагменты кода, помогает писать тесты и объясняет незнакомые конструкции прямо в редакторе.',
    keywords: 'гитхаб копайлот код разработка автодополнение'
  }),
  product({
    slug: 'spotify-premium', category: 'music', name: 'Spotify Premium', brandKey: 'spotify', brandMark: 'SP',
    color1: '#064c28', color2: '#18b758', basePrice: 349, isHit: 1,
    short: 'Любимая музыка и плейлисты без рекламных пауз.',
    description: 'Spotify Premium — музыкальная подписка с прослушиванием треков и подкастов без рекламы. В учебном магазине доступны тарифы на 1, 3, 6 и 12 месяцев.',
    keywords: 'спотифай музыка подписка аудио'
  }),
  product({
    slug: 'youtube-premium', category: 'music', name: 'YouTube Premium', brandKey: 'youtube', brandMark: '▶',
    color1: '#770f1c', color2: '#f2363c', basePrice: 399, isHit: 1,
    short: 'Смотри любимые видео и слушай музыку в удобном формате.',
    description: 'YouTube Premium — подписка, которая убирает рекламу в видео и открывает фоновое воспроизведение и доступ к YouTube Music. Удобно для учёбы и длинных плейлистов.',
    keywords: 'ютуб видео музыка подписка премиум'
  }),
  product({
    slug: 'vk-music-combo', category: 'music', name: 'VK Музыка Combo', brandKey: 'vk', brandMark: 'VK',
    color1: '#1050b3', color2: '#309dff', basePrice: 199,
    short: 'Музыкальная подписка для прослушивания любимых исполнителей.',
    description: 'VK Музыка Combo — комбо-подписка на музыку и дополнительные возможности экосистемы VK. Подходит для повседневного прослушивания плейлистов и подкастов.',
    keywords: 'вк музыка vk аудио подписка'
  }),
  product({
    slug: 'discord-nitro', category: 'games', name: 'Discord Nitro', brandKey: 'discord', brandMark: 'DC',
    color1: '#343d9d', color2: '#7780ff', basePrice: 449, isHit: 1,
    short: 'Больше возможностей для общения и персонализации профиля.',
    description: 'Discord Nitro — платная подписка для голосовых чатов и сообществ: расширенные возможности общения, кастомизация профиля и бонусы внутри сервиса.',
    keywords: 'дискорд nitro чат общение гейминг'
  }),
  product({
    slug: 'steam-gift-card', category: 'games', name: 'Steam Gift Card', brandKey: 'steam', brandMark: 'ST',
    color1: '#10233f', color2: '#236aab', basePrice: 590, isHit: 1, kind: 'steam',
    short: 'Подарочный сертификат для пополнения игрового баланса Steam.',
    description: 'Steam Gift Card — подарочная карта номиналом 500, 1 000 или 2 000 ₽ для пополнения кошелька Steam. В учебном режиме выдаётся демонстрационный код ZombieShop, а не действительный платёжный код Steam.',
    keywords: 'стим steam подарочная карта игры пополнение баланса'
  }),
  product({
    slug: 'xbox-game-pass-ultimate', category: 'games', name: 'Xbox Game Pass Ultimate', brandKey: 'xbox', brandMark: 'X',
    color1: '#11461e', color2: '#3baf45', basePrice: 1290, isNew: 1,
    short: 'Подписка на библиотеку игр для любителей игровых приключений.',
    description: 'Xbox Game Pass Ultimate — игровая подписка с доступом к библиотеке игр для консоли и ПК. В каталоге представлены варианты на разные сроки.',
    keywords: 'иксбокс xbox игры гейм пасс подписка'
  }),
  product({
    slug: 'canva-pro', category: 'work', name: 'Canva Pro', brandKey: 'canva', brandMark: 'Ca',
    color1: '#097ea0', color2: '#a249db', basePrice: 399, isHit: 1,
    short: 'Инструменты дизайна для презентаций, публикаций и фирменного стиля.',
    description: 'Canva Pro — расширенный тариф редактора графики: шаблоны, фирменные цвета, работа с изображениями и презентациями. Полезен студентам для оформления проектов и защит.',
    keywords: 'канва canva дизайн презентации шаблоны'
  }),
  product({
    slug: 'capcut-pro', category: 'work', name: 'CapCut Pro', brandKey: '', brandMark: 'CC',
    color1: '#18191c', color2: '#555b61', basePrice: 499,
    short: 'Профессиональные функции видеомонтажа и создания контента.',
    description: 'CapCut Pro — расширенный тариф видеоредактора с дополнительными эффектами, шаблонами и инструментами для монтажа коротких роликов и учебных видео.',
    keywords: 'капкат capcut видео монтаж редактор'
  }),
  product({
    slug: 'notion-plus', category: 'work', name: 'Notion Plus', brandKey: 'notion', brandMark: 'N',
    color1: '#232323', color2: '#69716c', basePrice: 690,
    short: 'Организация рабочих пространств, документов и проектов.',
    description: 'Notion Plus — тариф универсального рабочего пространства для заметок, планов, баз знаний и совместной работы над учебными проектами.',
    keywords: 'ноушен notion заметки проекты документы'
  }),
  product({
    slug: 'figma-professional', category: 'work', name: 'Figma Professional', brandKey: 'figma', brandMark: 'F',
    color1: '#632f94', color2: '#d45c99', basePrice: 1190,
    short: 'Совместная работа над интерфейсами и дизайн-проектами.',
    description: 'Figma Professional — профессиональный тариф редактора интерфейсов с расширенными возможностями совместной работы, библиотеками компонентов и прототипированием.',
    keywords: 'фигма figma интерфейсы дизайн прототипы'
  }),
  product({
    slug: 'telegram-premium', category: 'other', name: 'Telegram Premium', brandKey: 'telegram', brandMark: 'TG',
    color1: '#085e99', color2: '#39b9f2', basePrice: 690, isHit: 1,
    short: 'Расширенные возможности мессенджера и персонализация профиля.',
    description: 'Telegram Premium — подписка с расширенными возможностями мессенджера: увеличенные лимиты, настройка профиля и дополнительные функции общения.',
    keywords: 'телеграм telegram мессенджер премиум подписка'
  }),
  product({
    slug: 'zombieshop-gift-card', category: 'other', name: 'Сертификат ZombieShop', brandKey: '', brandMark: 'ZS',
    color1: '#274317', color2: '#659b23', basePrice: 500, isNew: 1, kind: 'certificate',
    short: 'Подари возможность выбрать любую цифровую подписку в ZombieShop.',
    description: 'Подарочный сертификат ZombieShop номиналом 500, 1 000 или 2 000 ₽. Отличный способ порадовать друга цифровой подпиской или игровым товаром из каталога магазина. В учебном режиме сертификат оформляется как демонстрационный заказ.',
    keywords: 'сертификат подарочный карта zombieshop'
  })
];

export const PROMOS = [
  { code: 'BRAINS10', discountType: 'percent', value: 10, minOrderAmount: 50000, maxUses: null, maxUsesPerUser: null, active: 1 },
  { code: 'ZOMBIE500', discountType: 'fixed', value: 50000, minOrderAmount: 200000, maxUses: null, maxUsesPerUser: null, active: 1 },
  { code: 'SLIME15', discountType: 'percent', value: 15, minOrderAmount: 300000, maxUses: null, maxUsesPerUser: null, active: 1 }
];

function buildVariants(def) {
  const now = nowIso();
  if (def.kind === 'steam') {
    return [
      { title: '500 ₽', variantType: 'denomination', nominal: 500, price: 59000, oldPrice: 66100, stock: 14 },
      { title: '1 000 ₽', variantType: 'denomination', nominal: 1000, price: 109000, oldPrice: 122100, stock: 19 },
      { title: '2 000 ₽', variantType: 'denomination', nominal: 2000, price: 209000, oldPrice: 234100, stock: 24 }
    ];
  }
  if (def.kind === 'certificate') {
    return [
      { title: '500 ₽', variantType: 'denomination', nominal: 500, price: 50000, oldPrice: null, stock: 14 },
      { title: '1 000 ₽', variantType: 'denomination', nominal: 1000, price: 100000, oldPrice: null, stock: 19 },
      { title: '2 000 ₽', variantType: 'denomination', nominal: 2000, price: 200000, oldPrice: null, stock: 24 }
    ];
  }
  return MONTHS.map((m, i) => ({
    title: m.title,
    variantType: 'subscription',
    durationMonths: m.months,
    price: Math.round(def.basePrice * m.months * m.coef) * 100,
    oldPrice: Math.round((def.basePrice * m.months) / 0.85) * 100,
    stock: 18 + ((PRODUCTS.indexOf(def) + 1) * 7 + i * 11) % 45
  }));
}

export function seed(db) {
  migrate(db);
  const now = nowIso();
  const result = { categories: 0, products: 0, variants: 0, promos: 0 };

  const insertCategory = db.prepare(`INSERT OR IGNORE INTO categories
    (slug, name, icon, color, description, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  CATEGORIES.forEach((c, i) => {
    const info = insertCategory.run(c.slug, c.name, c.icon, c.color, c.description, i, now, now);
    result.categories += Number(info.changes);
  });
  const categoryRows = db.prepare('SELECT * FROM categories').all();
  const catBySlug = new Map(categoryRows.map((r) => [r.slug, r]));

  const findProduct = db.prepare('SELECT id FROM products WHERE slug = ?');
  const insertProduct = db.prepare(`INSERT INTO products
    (slug, category_id, name, short_description, description, activation_instructions, included,
     brand_key, brand_mark, color1, color2, watermark, is_hit, is_new, is_active, sort_order,
     search_text, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`);
  const findVariant = db.prepare('SELECT id FROM product_variants WHERE product_id = ? AND title = ?');
  const insertVariant = db.prepare(`INSERT INTO product_variants
    (product_id, title, variant_type, duration_months, nominal, price, old_price, stock, reserved, is_active, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`);

  PRODUCTS.forEach((def, index) => {
    const category = catBySlug.get(def.category);
    let row = findProduct.get(def.slug);
    let productId;
    if (!row) {
      const searchText = normalizeSearch([
        def.name, def.slug, category?.name || '', def.short, def.description, def.keywords, def.brandMark
      ].join(' '));
      const info = insertProduct.run(
        def.slug, category.id, def.name, def.short, def.description, def.activation, def.included,
        def.brandKey || '', def.brandMark || '', def.color1, def.color2, def.name.split(' ')[0],
        def.isHit ? 1 : 0, def.isNew ? 1 : 0, index, searchText, now, now
      );
      productId = Number(info.lastInsertRowid);
      result.products += 1;
    } else {
      productId = row.id;
    }
    const variants = buildVariants(def);
    variants.forEach((v, vIndex) => {
      if (findVariant.get(productId, v.title)) return;
      insertVariant.run(
        productId, v.title, v.variantType, v.durationMonths ?? null, v.nominal ?? null,
        v.price, v.oldPrice ?? null, v.stock, vIndex, now, now
      );
      result.variants += 1;
    });
  });

  const insertPromo = db.prepare(`INSERT OR IGNORE INTO promo_codes
    (code, discount_type, value, min_order_amount, starts_at, ends_at, max_uses, max_uses_per_user, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`);
  for (const p of PROMOS) {
    const info = insertPromo.run(
      p.code, p.discountType, p.value, p.minOrderAmount, p.maxUses, p.maxUsesPerUser, p.active, now, now
    );
    result.promos += Number(info.changes);
  }

  db.prepare(`INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('indexing_enabled', 'auto', ?)`).run(now);

  return result;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const { createConfig } = await import('../config.js');
  const config = createConfig(process.env);
  const db = openDatabase(config.databasePath);
  const result = seed(db);
  console.log(`Seed завершён: категорий +${result.categories}, товаров +${result.products}, тарифов +${result.variants}, промокодов +${result.promos}.`);
  db.close();
}
