# Запуск и эксплуатация

## 1. Требования

- Node.js 24+ (используется встроенный `node:sqlite`).
- npm 11+.
- Свободные порты `3000` (магазин) и `4000` (ZombiePay).

## 2. Быстрый старт

```bash
npm install
npm run setup
npm run create-admin -- --email admin@example.com --password "НадёжныйПароль123"
npm start
```

- Магазин: http://localhost:3000
- Шлюз: http://localhost:4000
- Админка: http://localhost:3000/admin

`npm run setup` создаёт `.env` со случайными секретами, каталоги `data/`, `data/backups/`, `logs/`, применяет миграции и сиды.

## 3. Скрипты

| Команда | Назначение |
| --- | --- |
| `npm start` | Запуск магазина и шлюза вместе |
| `npm run dev` | Запуск с `--watch` |
| `npm run start:shop` | Только магазин |
| `npm run start:zombiepay` | Только шлюз |
| `npm run setup` | Первичная настройка |
| `npm run create-admin` | Создать/повысить администратора |
| `npm run db:migrate` | Применить миграции |
| `npm run db:seed` | Заполнить демо-данными |
| `npm run backup` | Резервная копия баз |
| `npm test` | Все тесты |

## 4. Переменные окружения

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `NODE_ENV` | `development` | Режим |
| `PORT` | `3000` | Порт магазина |
| `APP_URL` | `http://localhost:3000` | Публичный URL магазина |
| `DATABASE_PATH` | `./data/zombieshop.db` | База магазина |
| `SESSION_SECRET` | — | Подпись cookie (обязателен в production) |
| `SESSION_TTL_HOURS` | `168` | Срок сессии |
| `PAYMENT_PROVIDER` | `zombiepay` | `zombiepay` или `yookassa` |
| `PAYMENT_TIMEOUT_MS` | `8000` | Таймаут провайдера |
| `TEST_PAYMENT_ENABLED` | `true` | Показывать кнопку «ТЕСТ ОПЛАТА» и принимать тестовые заказы |
| `TEST_PAYMENT_AMOUNT` | `1` | Сумма тестового заказа в копейках (не меньше 1) |
| `ZOMBIEPAY_PORT` | `4000` | Порт шлюза |
| `ZOMBIEPAY_URL` | `http://localhost:4000` | API шлюза |
| `ZOMBIEPAY_DATABASE_PATH` | `./data/zombiepay.db` | База шлюза |
| `ZOMBIEPAY_API_SECRET` | — | Bearer-ключ мерчанта |
| `ZOMBIEPAY_WEBHOOK_SECRET` | — | Секрет подписи webhook |
| `ZOMBIEPAY_WEBHOOK_URL` | `http://localhost:3000/api/webhooks/zombiepay` | Куда слать webhook |
| `ZOMBIEPAY_RETRY_DELAYS_MS` | `400,1500,4000,10000` | Задержки повторов |
| `ZOMBIEPAY_MAX_ATTEMPTS` | `6` | Максимум попыток |
| `ZOMBIEPAY_DELAYED_MS` | `3500` | Задержка сценария delayed |
| `DELIVERY_MODE` | `demo` | `demo` или `inventory` |
| `ORDER_RESERVATION_MINUTES` | `15` | Время резерва |
| `WEBHOOK_TOLERANCE_SECONDS` | `300` | Окно проверки подписи |
| `INDEXING_ENABLED` | `false` | Индексация поисковиками |
| `DOCS_PUBLIC` | `true` | Доступность `/docs` |
| `SUPPORT_ENABLED` | `true` | Доступность поддержки |
| `YOOKASSA_SHOP_ID` / `YOOKASSA_SECRET_KEY` | — | Ключи API ЮKassa (при `PAYMENT_PROVIDER=yookassa`) |
| `YOOKASSA_API_URL` | `https://api.yookassa.ru/v3` | Базовый URL API ЮKassa |
| `YOOKASSA_RETURN_URL` | `${APP_URL}/payment/return` | Публичный HTTPS-адрес возврата после оплаты |

## 5. База данных

- SQLite в WAL-режиме, `foreign_keys=ON`, `busy_timeout=5000`.
- Миграции — `src/database/migrations/*.sql`, применяются автоматически при старте.
- Сиды идемпотентны: повторный запуск не создаёт дублей.
- Для сброса локальных тестовых данных остановите приложение и удалите `data/zombieshop.db` (и `-wal`/`-shm`), затем запустите снова.
- Миграции `004_order_test_flag.sql` и `005_customer_copy_cleanup.sql` применяются автоматически при следующем старте; для уже работающего процесса нужен перезапуск.
- После перезапуска проверьте `/checkout` и тестовый заказ, затем `/admin/webhooks` (для ЮKassa должна отображаться отметка `API`).

## 6. Резервное копирование

```bash
npm run backup
```

Создаёт согласованные копии через `VACUUM INTO` в `data/backups/` с меткой времени. Рекомендуется запускать по расписанию (cron / Планировщик задач Windows).

## 7. Логи

- `logs/shop.out.log`, `logs/shop.err.log`
- `logs/gw.out.log`, `logs/gw.err.log`

Формат — JSON-строки: `time`, `level`, `scope`, `message`, `meta`. В production направьте stdout/stderr в систему сбора логов.

## 8. Диагностика

| Симптом | Проверка |
| --- | --- |
| 503 от шлюза | Заполнен ли `ZOMBIEPAY_API_SECRET`, запущен ли `:4000` |
| Оплата не подтверждается | `ZOMBIEPAY_WEBHOOK_URL`, доступность магазина, журнал webhook |
| `rejected` в webhook | Подпись, окно времени, сумма/номер заказа |
| Заказ `paid`, но без кодов | Склад ключей, режим `DELIVERY_MODE`, повторная выдача |
| 403 CSRF | Обновить страницу, проверить `_csrf`/`X-CSRF-Token` |
| Нет стилей/иконок | Статика `/css`, `/js`, CSP |

## 9. Production-заметки

- Установите `NODE_ENV=production`, задайте стойкие секреты.
- Используйте HTTPS и reverse proxy; включите `Secure` cookie (автоматически при HTTPS `APP_URL`).
- Ограничьте доступ к `/admin` на уровне сети, если возможно.
- Настройте мониторинг `/health` обоих приложений.
- Храните `.env` вне репозитория и ограничьте права на файл.
