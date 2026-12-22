# ZombiePay — тестовый платёжный шлюз

## 1. Назначение и архитектура эмулятора

ZombiePay — отдельное Express-приложение (`zombiepay/`), эмулирующее банковский платёжный шлюз. Запускается на порту `4000` (по умолчанию) вместе с магазином через `scripts/start.js` или отдельно `npm run start:zombiepay`.

Компоненты:

| Файл | Назначение |
| --- | --- |
| `zombiepay/server.js` | HTTP-сервер, запуск воркера |
| `zombiepay/app.js` | Маршруты: публичные страницы, checkout, мерчант-API, health |
| `zombiepay/GatewayService.js` | Бизнес-логика: платежи, сценарии, возвраты, очередь webhook, воркер |
| `zombiepay/schema.sql` | Таблицы `gateway_payments`, `gateway_refunds`, `gateway_webhook_events` |
| `zombiepay/views/*.ejs` | Дашборд, страница оплаты, 404 |
| `zombiepay/public/gateway.{css,js}` | Стили и клиентская логика checkout |
| `data/zombiepay.db` | База шлюза (SQLite, WAL) |

Шлюз хранит собственные платежи и возвраты, не имеет доступа к базе магазина и общается с ним только через HTTP: входящие вызовы мерчант-API и исходящие подписанные webhook.

## 2. API

Базовый URL: `http://localhost:4000/api/v1`. Авторизация: `Authorization: Bearer <ZOMBIEPAY_API_SECRET>`. Без ключа/с неверным ключом — `401 { error: { code: "unauthorized" } }`; если секрет не настроен — `503 gateway_not_configured`.

### 2.1. Мерчант-API

| Метод | Путь | Назначение |
| --- | --- | --- |
| POST | `/payments` | Создать платёж (`Idempotency-Key` обязателен) |
| GET | `/payments/:id` | Получить платёж |
| POST | `/payments/:id/cancel` | Отменить платёж |
| POST | `/payments/:id/refunds` | Создать возврат (`Idempotency-Key` обязателен) |
| GET | `/payments/:id/refunds` | Список возвратов платежа |

Создание платежа:

```json
{
  "amount": 89900,
  "currency": "RUB",
  "order_number": "ZMB-2026-00001",
  "description": "Заказ ZMB-2026-00001 в ZombieShop",
  "return_url": "http://localhost:3000/payment/return?order=...",
  "metadata": { "order_public_id": "…", "order_id": 1 }
}
```

Ответ `201` (или `200` при повторе с тем же `Idempotency-Key`):

```json
{
  "id": "pay_…",
  "status": "pending",
  "amount": 89900,
  "currency": "RUB",
  "order_number": "ZMB-2026-00001",
  "confirmation_url": "http://localhost:4000/checkout/<token>",
  "created_at": "…"
}
```

В ответе API нет отдельного `confirmation_token`: магазин извлекает токен из `confirmation_url` (или открывает ссылку). `POST /payments` всегда создаёт платёж в статусе `pending`; выбранный сценарий применяется на странице checkout.

Создание возврата:

```json
{ "amount": 89900, "reason": "Возврат по заявке", "simulate_failure": false }
```

Ответ `201`/`200`: `{ id, payment_id, amount, currency, status, ... }`.

### 2.2. Публичные страницы и checkout

| Метод | Путь | Назначение |
| --- | --- | --- |
| GET | `/` | Дашборд: статистика, последние платежи и webhook |
| GET | `/health` | `{ status: "ok", service: "zombiepay" }` |
| GET | `/checkout/:token` | Страница оплаты (pending — форма сценариев, иначе результат) |
| POST | `/checkout/:token/pay` | Применить сценарий (`{ scenario }`) |
| POST | `/checkout/:token/cancel` | Отменить платёж |
| GET | `/checkout/:token/status` | `{ status, status_label, error_*, redirect_url }` для polling |

## 3. Структура сообщений

Webhook-событие имеет вид:

```json
{
  "id": "evt_…",
  "type": "payment.succeeded",
  "created_at": "2026-12-22T10:00:00.000Z",
  "data": {
    "payment": {
      "id": "pay_…",
      "status": "succeeded",
      "amount": 89900,
      "currency": "RUB",
      "order_number": "ZMB-2026-00001",
      "paid_at": "…",
      "error_code": null,
      "error_message": null
    }
  }
}
```

Заголовки доставки:

- `X-ZombiePay-Signature: hex(HMAC-SHA256(webhookSecret, "<timestamp>.<rawBody>"))`
- `X-ZombiePay-Timestamp: <unix seconds>`
- `X-ZombiePay-Event-Id: <id>`
- `X-ZombiePay-Attempt: <1..maxAttempts>`

Типы событий: `payment.succeeded`, `payment.failed`, `payment.cancelled`, `payment.expired`.

## 4. Тестовые сценарии

| Сценарий | Поведение шлюза | Результат в магазине |
| --- | --- | --- |
| `success` | Платёж `succeeded`, webhook `payment.succeeded` | Заказ `fulfilled`, ключи выданы |
| `declined` | Платёж `failed`, `error_code = card_declined`, webhook `payment.failed` | Заказ `failed`, резерв снят, возможна повторная оплата |
| `insufficient_funds` | Платёж `failed`, `error_code = insufficient_funds` | Заказ `failed` |
| `cancelled` | Платёж `cancelled`, webhook `payment.cancelled` | Заказ `cancelled` |
| `expired` | Платёж `expired`, webhook `payment.expired` | Заказ `expired` |
| `delayed` | Платёж `processing`, финализация через `ZOMBIEPAY_DELAYED_MS`, затем `succeeded` + webhook | Заказ `pending/processing` → `fulfilled` |
| `duplicate_webhook` | Два webhook-события с одинаковым `event_id` | Первое `processed`, второе `duplicate`, ключи не дублируются |
| `retry_webhook` | Первая доставка с неверной подписью, повтор — с корректной | Магазин отвечает `401`, шлюз повторяет, второе событие `processed` |

## 5. Конфигурация

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `ZOMBIEPAY_PORT` | `4000` | Порт шлюза |
| `ZOMBIEPAY_URL` | `http://localhost:4000` | Серверный адрес API |
| `ZOMBIEPAY_PUBLIC_URL` | = `ZOMBIEPAY_URL` | Публичный адрес для `confirmation_url` |
| `ZOMBIEPAY_DATABASE_PATH` | `./data/zombiepay.db` | База шлюза |
| `ZOMBIEPAY_API_SECRET` | — | Bearer-ключ мерчант-API |
| `ZOMBIEPAY_WEBHOOK_SECRET` | — | Секрет HMAC-подписи |
| `ZOMBIEPAY_WEBHOOK_URL` | `http://localhost:3000/api/webhooks/zombiepay` | Адрес магазина для webhook |
| `ZOMBIEPAY_RETRY_DELAYS_MS` | `400,1500,4000,10000` | Задержки между попытками (мс) |
| `ZOMBIEPAY_MAX_ATTEMPTS` | `6` | Максимум попыток доставки |
| `ZOMBIEPAY_DELAYED_MS` | `3500` | Задержка финализации `delayed` |
| `ZOMBIEPAY_TOKEN_TTL_MINUTES` | `60` | Срок жизни confirmation-токена |

## 6. Webhook и повторная доставка

- При финализации платежа `GatewayService.enqueueWebhook` создаёт строку `gateway_webhook_events` (`pending`, `attempts = 0`, `next_attempt_at = now`).
- Воркер (`startWorker(intervalMs)`, по умолчанию 40–250 мс в зависимости от запуска) выбирает созревшие события (`status = 'pending' AND next_attempt_at <= now`) и отправляет POST на `ZOMBIEPAY_WEBHOOK_URL` с подписью.
- Ответ `2xx` → событие `delivered` (`delivered_at`), `last_status_code` сохраняется.
- Ответ `4xx/5xx` или сетевая ошибка → `attempts += 1`; если попыток меньше `ZOMBIEPAY_MAX_ATTEMPTS`, статус остаётся `pending`, `next_attempt_at = now + retryDelaysMs[attempts - 1]`; иначе `failed`. `last_error` и `last_status_code` доступны в дашборде.
- Сценарий `duplicate_webhook` создаёт два события с одним `event_id`; магазин гарантирует идемпотентность.
- Сценарий `retry_webhook` для первой попытки намеренно подписывает тело неверным секретом: магазин возвращает `401`, шлюз повторяет доставку с корректной подписью.

## 7. Дашборд `http://localhost:4000`

Отображает статистику (`stats()`: платежи и webhook по статусам), последние платежи с возможностью открыть checkout и последние webhook-события с попытками, статусами и ошибками. Используется для демонстрации и отладки интеграции.

## 8. Ограничения

- Платёж создаётся только через мерчант-API; отдельного эмулятора банковских карт нет.
- Суммы возвратов проверяются на положительность и не превышают сумму платежа; частичные возвраты поддерживаются на уровне API шлюза, но магазин инициирует возврат на полную сумму заказа.
- Реальные денежные средства не списываются; все сценарии являются учебной симуляцией.
