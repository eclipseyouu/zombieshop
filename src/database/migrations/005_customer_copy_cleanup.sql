PRAGMA foreign_keys = ON;

UPDATE categories
SET description = 'Нейросети и ИИ-помощники для работы, творчества и повседневных задач.'
WHERE slug = 'ai';

UPDATE products
SET description = 'ChatGPT Plus — расширенный тариф популярного ИИ-ассистента. Помогает разбирать материалы, готовить черновики текстов, объяснять код и структурировать идеи. В каталоге ZombieShop представлены варианты на 1, 3, 6 и 12 месяцев.'
WHERE slug = 'chatgpt-plus';

UPDATE products
SET description = 'Claude Max 5x — расширенный тариф для тех, кто много работает с ИИ: большие объёмы переписки, сложные задачи и длинные документы. В каталоге доступны сроки от 1 до 12 месяцев.'
WHERE slug = 'claude-max-5x';

UPDATE products
SET description = 'Perplexity Pro — ИИ-поисковик, который отвечает на вопросы и приводит ссылки на источники. Удобен для обзоров, исследований и быстрой проверки фактов.'
WHERE slug = 'perplexity-pro';

UPDATE products
SET description = 'Cursor Pro — редактор кода, построенный вокруг ИИ-подсказок: объяснение фрагментов, рефакторинг и генерация кода по описанию. Помогает быстрее разбираться в проектах и писать более чистый код.'
WHERE slug = 'cursor-pro';

UPDATE products
SET description = 'Spotify Premium — музыкальная подписка с прослушиванием треков и подкастов без рекламы. В каталоге доступны тарифы на 1, 3, 6 и 12 месяцев.'
WHERE slug = 'spotify-premium';

UPDATE products
SET description = 'YouTube Premium — подписка, которая убирает рекламу в видео и открывает фоновое воспроизведение и доступ к YouTube Music. Удобно для долгих плейлистов и фонового прослушивания.'
WHERE slug = 'youtube-premium';

UPDATE products
SET description = 'Steam Gift Card — подарочная карта номиналом 500, 1 000 или 2 000 ₽ для пополнения кошелька Steam. В тестовом режиме вместо платёжного кода Steam выдаётся тестовый код ZombieShop.'
WHERE slug = 'steam-gift-card';

UPDATE products
SET description = 'Canva Pro — расширенный тариф редактора графики: шаблоны, фирменные цвета, работа с изображениями и презентациями. Полезен для оформления презентаций, соцсетей и проектов.'
WHERE slug = 'canva-pro';

UPDATE products
SET description = 'CapCut Pro — расширенный тариф видеоредактора с дополнительными эффектами, шаблонами и инструментами для монтажа коротких роликов и видео для соцсетей.'
WHERE slug = 'capcut-pro';

UPDATE products
SET description = 'Notion Plus — тариф универсального рабочего пространства для заметок, планов, баз знаний и совместной работы над проектами.'
WHERE slug = 'notion-plus';

UPDATE products
SET description = 'Подарочный сертификат ZombieShop номиналом 500, 1 000 или 2 000 ₽. Отличный способ порадовать друга цифровой подпиской или игровым товаром из каталога магазина.'
WHERE slug = 'zombieshop-gift-card';

UPDATE products
SET activation_instructions = '1. После подтверждения оплаты откройте страницу заказа. 2. Скопируйте код вида ZMB-XXXX-XXXX-XXXX. 3. Сохраните его в личном кабинете. Если заказ оформлен в тестовом режиме, код предназначен для проверки выдачи и не активирует сторонний сервис.'
WHERE activation_instructions LIKE '%учебном режиме%';
