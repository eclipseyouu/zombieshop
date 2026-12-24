# API и интеграция

Базовый URL магазина: `http://localhost:3000`. Все JSON-ответы магазина имеют вид `{ success: true, ... }` или `{ success: false, error: { code, message, details? } }`.

Для изменяющих запросов требуется CSRF-токен: заголовок `X-CSRF-Token` (значение из `<meta name="csrf-token">`) либо поле `_csrf` в форме. Куки сессии передаются браузером автоматически.

## 1. Магазин: корзина и избранное

| Метод | Путь | Тело | Ответ |
| --- | --- | --- | --- |
| GET | `/api/cart` | — | `{ success, cart }` |
| POST | `/api/cart/items` | `{ variantId, quantity }` | `{ success, cart, message }` |
| PATCH | `/api/cart/items/:id` | `{ quantity }` | `{ success, cart }` |
| DELETE | `/api/cart/items/:id` | — | `{ success, cart }` |
| DELETE | `/api/cart` | — | `{ success, cart }` |
| POST | `/api/cart/promo` | `{ code }` | `{ success, cart }` |
| DELETE | `/api/cart/promo` | — | `{ success, cart }` |
| POST | `/api/favorites/:productId` | — | `{ success, favorited, favoritesCount }` |

`cart` содержит `items`, `issues`, `subtotal`, `discount`, `total`, `count`, `promo`, `hasBlockingIssues`.

## 2. Магазин: заказы

| Метод | Путь | Назначение |
| --- | --- | --- |
| POST | `/api/orders` | Создать заказ из корзины (заголовок `Idempotency-Key`) |
| POST | `/api/orders/:publicId/pay` | Создать/повторить платёж, вернуть `redirect_url` |
| POST | `/api/orders/:publicId/cancel` | Отменить неоплаченный заказ |
| POST | `/api/orders/:publicId/refund` | Создать заявку на возврат |
| GET | `/api/orders/:publicId/status` | Статус заказа для polling |

Пример создания заказа:

```json
{
  "email": "ivan@example.com",
  "customerName": "Иван",
  "promoCode": "BRAINS10"
}
```

`customerName` необязателен (при пустом значении сохраняется «Покупатель»). Для тестового заказа на товары из корзины передаётся `"testPayment": true`: промокод не применяется, сумма равна `TEST_PAYMENT_AMOUNT` (не больше стоимости товаров), заказ получает `is_test=1`, сразу переводится в `fulfilled` с тестовыми кодами, а склад не расходуется. Если `TEST_PAYMENT_ENABLED=false`, запрос отклоняется с `400 TEST_PAYMENT_DISABLED`.

Ответ (201, либо 200 при повторе с тем же `Idempotency-Key`):

```json
{
  "success": true,
  "reused": false,
  "order": { "public_id": "…", "order_number": "ZMB-2026-00001", "status": "created", "total": 89900, "is_test": false, "email": "ivan@example.com" },
  "redirect_url": "/order/…"
}
```

Оплата запускается отдельным запросом `POST /api/orders/:publicId/pay`. Ответ содержит `confirmation_url` и `redirect_url`: для ZombiePay это страница оплаты шлюза, для ЮKassa — `confirmation_url` провайдера.

`GET /api/orders/:publicId/status` возвращает `{ success, order_status, paid, payment_status }`. Доступ: владелец заказа, администратор или любой обладатель публичной ссылки гостевого заказа.

## 3. Магазин: поддержка

| Метод | Путь | Назначение |
| --- | --- | --- |
| POST | `/support/chats` | Создать обращение (HTML-форма: `subject`, `message`, `orderPublicId`, `_csrf`) |
| GET | `/api/support/chats/:id/messages?after=<id>` | Новые сообщения |
| POST | `/api/support/chats/:id/messages` | Отправить сообщение (`{ body }`) |

## 4. Магазин: webhook

`POST /api/webhooks/zombiepay`

Заголовки:

- `X-ZombiePay-Signature: HMAC-SHA256(webhookSecret, "<timestamp>.<rawBody>")`
- `X-ZombiePay-Event-Id`
- `X-ZombiePay-Timestamp` (Unix-секунды)
- `X-ZombiePay-Attempt`

Обработка:

1. Проверка подписи и допустимого окна времени (`WEBHOOK_TOLERANCE_SECONDS`).
2. Дедупликация по `event_id`.
3. Сверка платежа через `getPayment` провайдера.
4. Применение статуса к заказу.
5. Запись в `webhook_events`.

Коды ответа: `200` — обработано, дубликат (`status: "duplicate"`) или проигнорировано (`status: "ignored"`, `reason: "payment_not_found"`); `400` — несоответствие суммы/валюты/номера заказа или некорректный payload; `401` — неверная, отсутствующая или просроченная подпись; `502` — провайдер недоступен или платёж не найден при сверке.

Некорректный JSON в теле запроса возвращает `400` с кодом `INVALID_JSON`. Неверная подпись фиксируется в `webhook_events` с `signature_valid = 0` и `result = "invalid_signature"`.

`POST /api/webhooks/yookassa` принимает уведомления ЮKassa без HMAC-подписи и всегда проверяет платёж через `GET /payments/:id` с Basic-авторизацией магазина. Проверяются `id`, получатель, статус, сумма, валюта и `metadata.order_number`; тело уведомления не используется для смены суммы или статуса. Ответы: `200` — обработано/дубликат/неизвестное событие, `400` — некорректный payload или несовпадение данных, `502` — ошибка или недоступность API ЮKassa (повтор уведомления). Подробности — в `docs/yookassa.md`.

## 5. ZombiePay: мерчант-API

Базовый URL: `http://localhost:4000/api/v1`. Авторизация: `Authorization: Bearer <ZOMBIEPAY_API_SECRET>`.

| Метод | Путь | Назначение |
| --- | --- | --- |
| POST | `/payments` | Создать платёж (Idempotency-Key) |
| GET | `/payments/:id` | Получить платёж |
| POST | `/payments/:id/cancel` | Отменить платёж |
| POST | `/payments/:id/refunds` | Создать возврат (Idempotency-Key) |
| GET | `/payments/:id/refunds` | Список возвратов |

Создание платежа:

```json
{
  "amount": 89900,
  "currency": "RUB",
  "order_number": "ZMB-2026-00001",
  "description": "Заказ ZMB-2026-00001",
  "return_url": "http://localhost:3000/payment/return",
  "metadata": { "order_public_id": "…" }
}
```

Ответ содержит `id`, `status`, `confirmation_url`, `amount`, `currency`.

## 6. ZombiePay: публичные страницы

- `GET /checkout/:token` — страница оплаты.
- `POST /checkout/:token/pay` — применить сценарий (`scenario`).
- `POST /checkout/:token/cancel` — отменить платёж.
- `GET /checkout/:token/status` — статус для polling.
- `GET /health` — проверка доступности.

## 7. Ошибки

```json
{
  "success": false,
  "error": {
    "code": "CART_EMPTY",
    "message": "Корзина пуста",
    "details": null
  }
}
```

Типовые коды: `VALIDATION_ERROR`, `INVALID_JSON`, `AUTH_REQUIRED`, `FORBIDDEN`, `CSRF_INVALID`, `NOT_FOUND`, `CART_EMPTY`, `OUT_OF_STOCK`, `PROMO_NOT_FOUND`, `PROMO_MIN_AMOUNT`, `ORDER_NOT_PAYABLE`, `PAYMENT_PROVIDER_UNAVAILABLE`, `PAYMENT_PROVIDER_NOT_CONFIGURED`, `PAYLOAD_TOO_LARGE`, `RATE_LIMITED`.

## 8. Идемпотентность и повторы

- Повторный `POST /api/orders` с тем же `Idempotency-Key` возвращает существующий заказ.
- Повторное создание платежа/возврата в ZombiePay возвращает исходный объект.
- Повторный webhook не меняет состояние и фиксируется как `duplicate`.

## 9. Ограничения

- Тело запроса: 300 КБ для магазина, 100 КБ для шлюза.
- Лимиты входа и регистрации — по IP.
- Реальные списания отсутствуют: ZombiePay имитирует банк.
