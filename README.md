# ZombieShop

Fullstack-проект: интернет-магазин цифровых товаров **ZombieShop** и платёжный шлюз **ZombiePay** с альтернативным подключением ЮKassa. Реализован полный цикл электронной коммерции: каталог, корзина, промокоды, заказ, оплата через внешний шлюз с проверкой webhook, выдача цифровых ключей, возвраты, отзывы, поддержка клиентов и админ-панель.

## Возможности

- **Витрина:** главная страница, каталог из 19 товаров и 5 категорий, поиск, фильтры, сортировка, пагинация, страницы товаров с тарифами, избранное.
- **Покупка:** корзина (гостевая и пользовательская), промокоды `BRAINS10` (−10%), `ZOMBIE500` (−500 ₽), `SLIME15` (−15%), оформление заказа с `Idempotency-Key`.
- **Оплата:** ZombiePay (сценарии `success`, `declined`, `insufficient_funds`, `cancelled`, `expired`, `delayed`, `duplicate_webhook`, `retry_webhook`), ЮKassa (API, webhook со сверкой через `getPayment`, возвраты) и тестовая оплата за 0,01 ₽.
- **Webhook:** HMAC-SHA256-подпись для ZombiePay, защита от replay по timestamp, дедупликация по `event_id`, обязательная сверка статуса через API провайдера, журнал доставок; для ЮKassa — сверка каждого уведомления через API.
- **Выдача:** режим `demo` (генерация ключей `ZMB-XXXX-XXXX-XXXX`) и режим `inventory` (атомарная выдача ключей со склада, частичная выдача при нехватке).
- **Аккаунт:** регистрация, вход, личный кабинет, история заказов, ключи, отзывы после покупки, заявки на возврат.
- **Поддержка:** чат покупателя и администратора.
- **Админ-панель:** дашборд, товары, склад, заказы, возвраты, промокоды, пользователи, поддержка, журнал webhook.
- **Безопасность:** серверные сессии, CSRF, CSP без inline-скриптов, `scrypt`-хеши паролей, защита от open redirect и SQL-инъекций, экранирование EJS.
- **Документация:** 16 тематических документов, 11 Mermaid-диаграмм с PNG-экспортом, отчёт, презентация, текст выступления и протокол тестирования.

## Стек

- **Runtime:** Node.js 24+ (используется встроенный `node:sqlite`, ESM).
- **Сервер:** Express 4, EJS, `dotenv`, `marked`, `lucide`.
- **БД:** SQLite в режиме WAL, две независимые базы (`data/zombieshop.db`, `data/zombiepay.db`).
- **Клиент:** ванильный JavaScript, один файл `/js/app.js`, CSS-переменные, шрифты Manrope/Unbounded/JetBrains Mono, иконки lucide.
- **Тесты:** `node:test`, `supertest`, `playwright-core` (Edge/Chrome headless).

## Структура

```
src/                 код магазина: маршруты, сервисы, репозитории, middleware, БД
zombiepay/           платёжный шлюз и его представления
views/               EJS-шаблоны магазина
public/              CSS, JS, шрифты, изображения
scripts/             setup, start, create-admin, backup
tests/               unit, gateway, integration, security, e2e
docs/                документация, скриншоты, диаграммы, отчёт, презентация
data/                рабочие базы SQLite (не коммитятся)
prototype/           исходный HTML-прототип дизайна
```

## Быстрый старт

Требуется Node.js 24 или новее.

```bash
npm ci
npm run setup
npm run create-admin
npm start
```

После запуска:

- магазин — http://localhost:3000
- шлюз ZombiePay — http://localhost:4000
- документация в приложении — http://localhost:3000/docs

`npm run setup` создаёт `.env` из `.env.example`, базы данных, применяет миграции и сиды. `npm run create-admin` выводит логин и пароль созданного администратора в консоль. Демо-режим выдачи ключей включается по умолчанию (`DELIVERY_MODE=demo`).

### Переменные окружения

Основные параметры `.env` (подробно — `.env.example` и `docs/deployment.md`):

| Переменная | Назначение |
| --- | --- |
| `PORT`, `APP_URL` | Порт и публичный адрес магазина |
| `DATABASE_PATH` | Путь к БД магазина |
| `SESSION_SECRET` | Секрет сессий |
| `PAYMENT_PROVIDER` | `zombiepay` или `yookassa` |
| `TEST_PAYMENT_ENABLED`, `TEST_PAYMENT_AMOUNT` | Кнопка тестовой оплаты и её сумма в копейках (по умолчанию `1`) |
| `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY` | Ключи API ЮKassa |
| `YOOKASSA_API_URL`, `YOOKASSA_RETURN_URL` | Базовый URL API и публичный адрес возврата |
| `DELIVERY_MODE` | `demo` или `inventory` |
| `ZOMBIEPAY_PORT`, `ZOMBIEPAY_URL`, `ZOMBIEPAY_PUBLIC_URL` | Адреса шлюза |
| `ZOMBIEPAY_API_SECRET`, `ZOMBIEPAY_WEBHOOK_SECRET` | Секреты мерчант-API и подписи webhook |
| `ZOMBIEPAY_WEBHOOK_URL` | Адрес webhook магазина |
| `ORDER_RESERVATION_MINUTES`, `WEBHOOK_TOLERANCE_SECONDS` | Время резерва и окно timestamp |
| `INDEXING_ENABLED`, `DOCS_PUBLIC` | Индексация и доступ к `/docs` |

## Команды

| Команда | Действие |
| --- | --- |
| `npm start` | Запуск магазина и шлюза одной командой |
| `npm run dev` | Запуск с `--watch` |
| `npm run setup` | Создание `.env`, миграции и сиды |
| `npm run create-admin` | Создание администратора |
| `npm run db:migrate` | Применение миграций |
| `npm run db:seed` | Заполнение каталога демо-данными |
| `npm run backup` | Резервная копия баз |
| `npm run start:zombiepay` | Запуск только шлюза |
| `npm test` | 68 автоматических тестов (unit, gateway, integration, security, ЮKassa, тестовая оплата) |
| `npm run test:e2e` | 30 браузерных проверок и 16 скриншотов |
| `npm run screenshots` | Только генерация скриншотов |

Для e2e нужен установленный Edge или Chrome; при нестандартном пути укажите `E2E_BROWSER_PATH`.

## Документация

- [Требования](docs/requirements.md)
- [Установка и запуск](docs/installation.md)
- [Архитектура](docs/architecture.md)
- [База данных](docs/database.md)
- [Интеграция с платёжным шлюзом](docs/payment-integration.md)
- [ZombiePay](docs/zombiepay.md)
- [YooKassa](docs/yookassa.md)
- [API](docs/api.md)
- [Безопасность](docs/security.md)
- [Тестирование](docs/testing.md)
- [Протокол тестирования](docs/test-protocol.md)
- [Отладка](docs/debugging.md)
- [Развёртывание](docs/deployment.md)
- [Руководство пользователя](docs/user-guide.md)
- [Руководство администратора](docs/admin-guide.md)
- [Сценарий защиты](docs/defense.md)
- [Диаграммы](docs/diagrams/)
- [Отчёт](docs/report/report.md) ([DOCX](docs/report/ZombieShop_Report.docx))
- [Презентация](docs/presentation/slides.md) ([PPTX](docs/presentation/ZombieShop.pptx)) и [текст выступления](docs/presentation/speech.md)

## Ограничения

- По умолчанию используется ZombiePay: реальные денежные средства не списываются, шлюз эмулирует банк. Для настоящих платежей включите `PAYMENT_PROVIDER=yookassa` и настройте ключи и HTTPS.
- Кнопка «ТЕСТ ОПЛАТА» имитирует покупку товаров из корзины за `TEST_PAYMENT_AMOUNT` (0,01 ₽), не использует платёжный провайдер и не расходует ключи склада.
- SQLite рассчитан на один процесс и небольшую нагрузку; для промышленной эксплуатации требуется внешняя СУБД и HTTPS на прокси.
- Почтовые уведомления и отправка ключей на email не выполняются — ключи доступны на странице заказа и в личном кабинете.
- Адаптер ЮKassa и webhook проверены на локальном fake API; перед реальным запуском нужны боевые ключи, публичный HTTPS-домен и проверка минимальной суммы платежа.

## Лицензия

Используемые изображения и шрифты предназначены для использования в проекте ZombieShop.
