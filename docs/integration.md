# Интеграция с платёжным шлюзом

Документ описывает платёжный модуль ZombieShop: компоненты, последовательность оплаты, контракты API и вебхуков, идемпотентность, сверку статусов, возвраты, адаптеры провайдеров и тестовые сценарии.

## 1. Компоненты

| Компонент | Расположение | Назначение |
| --- | --- | --- |
| Витрина и заказы | `src/routes/checkout.js`, `src/store/orders.js`, `src/store/cart.js` | Корзина, оформление заказа, страница заказа, приём оплаты, страница возврата с оплаты, API статуса |
| `PaymentService` | `src/services/payments.js` | Единая точка работы с платежами: создание платежа, обработка вебхуков, сверка, возвраты |
| Адаптер провайдера | `src/payments/adapters/emulator.js`, `src/payments/adapters/yookassa.js` | Преобразование внутренних вызовов в API конкретного шлюза и нормализация ответов |
| Подпись вебхуков | `src/payments/signing.js` | HMAC-SHA256, проверка метки времени и подписи за постоянное время |
| Деньги | `src/payments/money.js` | Строго целые копейки внутри системы, строки `"1234.50"` на границе со шлюзом |
| Эмулятор ZombiePay | `gateway/app.js`, `gateway/server.js`, `gateway/page.js`, `gateway/scenarios.js` | Тестовый платёжный шлюз: API платежей и возвратов, HTML-страница оплаты, доставка вебхуков с повторами |
| Админка | `src/routes/admin.js` | Просмотр платежей и вебхуков, сверка, возвраты, журнал событий |

Внутри системы все суммы хранятся в **копейках** (`amount_kopecks`, `total_kopecks`). На границе со шлюзом суммы передаются как рубли с двумя знаками: `{ "value": "2190.00", "currency": "RUB" }`. Валюты, отличные от валюты заказа, отклоняются.

Провайдер выбирается переменной `PAYMENT_PROVIDER` (`emulator` | `yookassa`) в `src/runtime.js` → `buildAdapter(config)`. Остальной код от провайдера не зависит.

## 2. Последовательность оплаты

```
Покупатель            Магазин (3000)              PaymentService           Шлюз ZombiePay (4000)
    |                       |                            |                         |
    |-- POST /order/:id/pay ->|                            |                         |
    |                       |-- startPayment(publicId) ->|                         |
    |                       |                            |-- POST /api/payments -->|  (Idempotence-Key)
    |                       |                            |<-- payment {id, pending, confirmation_url}
    |                       |<-- платёж сохранён (payments)                         |
    |<-- 302 на confirmation_url -------------------------|                         |
    |-- GET /checkout/:payId ----------------------------------------------------->|
    |<-- HTML-страница оплаты (карта, срок, CVC) ----------------------------------|
    |-- POST /checkout/:payId (card_number, action=pay) -------------------------->|
    |                       |                            |         платёж succeeded/canceled
    |                       |<== POST /api/payments/webhook (HMAC) =================|  (с повторами)
    |                       |-- handleWebhook -> verify -> processEvent (транзакция)
    |                       |     payment -> succeeded, заказ -> paid, ключи выданы |
    |<-- 303 на /pay/return?order=...&payment_id=...&status=... --------------------|
    |-- GET /pay/return ---->| syncOrder (сверка по API)  |                         |
    |<-- страница с опросом /api/orders/:id/status ---------------------------------|
    |-- GET /api/orders/:id/status (poll) -->| syncOrder |-- GET /api/payments/:id ->|
    |<-- { status: "paid", keys: ["ZMB-..."] } -----------|                         |
```

Ключевые свойства:

1. **Платёж создаётся на сервере** до редиректа; сумма берётся из заказа, а не из формы.
2. **Заказ оплачивается только по данным шлюза**: через подписанный вебхук или через сверку `getPayment` по API. Параметры возврата (`status=succeeded` в URL) не влияют на статус заказа.
3. **Выдача ключей и уменьшение остатков** происходят в одной транзакции с переводом платежа в `succeeded` и заказа в `paid`; повторная обработка не создаёт дублей.
4. **Статус всегда сходится**, даже если вебхук потерян, задержан, продублирован или пришёл не в том порядке: активный опрос шлюза и защита переходов состояний.

## 3. API эмулятора ZombiePay

Базовый URL: `http://localhost:4000` (настраивается `EMULATOR_BASE_URL`). Все API-запросы требуют заголовок `X-Api-Key: <EMULATOR_API_KEY>`; мутирующие запросы — `Idempotence-Key`.

| Метод и путь | Назначение | Тело запроса | Ответ |
| --- | --- | --- | --- |
| `POST /api/payments` | Создать платёж | `{ amount: { value, currency }, capture: true, description, return_url, metadata }` | `201/200` объект платежа |
| `GET /api/payments/:id` | Получить платёж | — | объект платежа |
| `POST /api/refunds` | Создать возврат | `{ payment_id, amount: { value, currency }, reason }` | объект возврата |
| `GET /api/refunds/:id` | Получить возврат | — | объект возврата |
| `GET /checkout/:paymentId` | HTML-страница оплаты | — | HTML |
| `POST /checkout/:paymentId` | Подтвердить/отменить платёж | form: `card_number, expiry, cvc, cardholder, action=pay\|cancel` | `303` на `return_url` |
| `GET /api/health` | Проверка шлюза | — | `{ ok: true, ... }` |

Объект платежа:

```json
{
  "id": "pay_1b8c69bbbb04addf",
  "status": "pending",
  "paid": false,
  "amount": { "value": "2190.00", "currency": "RUB" },
  "description": "Заказ ZM-PL4B5F · ZombieShop",
  "metadata": { "order_id": "ZM-PL4B5F" },
  "confirmation": { "type": "redirect", "confirmation_url": "http://localhost:4000/checkout/pay_1b8c69bbbb04addf" },
  "error_code": null,
  "error_message": null,
  "test": true,
  "refunded_amount": { "value": "0.00", "currency": "RUB" }
}
```

Статусы платежа: `pending` → `succeeded` | `canceled`. Для `canceled` заполняются `error_code` и `error_message` (например, `insufficient_funds`).

Объект возврата: `{ id: "ref_...", payment_id, status: "succeeded", amount, reason, created_at }`. Возврат возможен только для успешного платежа и в пределах невозвращённого остатка; при превышении — `400 invalid_amount`, при неверном состоянии — `409 invalid_state`, при конфликте идемпотентности — `409 idempotence_key_conflict`.

Коды ошибок API шлюза: `unauthorized` (401), `not_found` (404), `invalid_amount` / `invalid_request` (400), `invalid_state` / `idempotence_key_conflict` (409), `internal_error` (500).

Эмулятор хранит состояние в памяти и (если задан `GATEWAY_DATA_PATH`) в JSON-файле; после перезапуска платежи и возвраты сохраняются.

## 4. Вебхуки шлюза

Шлюз отправляет события на `MERCHANT_WEBHOOK_URL` (по умолчанию `http://localhost:3000/api/payments/webhook`) методом `POST`.

Заголовки:

| Заголовок | Значение |
| --- | --- |
| `Content-Type` | `application/json` |
| `User-Agent` | `ZombiePay-Webhook/1.0` |
| `X-Event-Id` | Идентификатор события, совпадает с `event_id` в теле |
| `X-Timestamp` | Unix-время в секундах на момент отправки |
| `X-Signature` | `hex(HMAC_SHA256(secret, X-Timestamp + "." + rawBody))` |

Тело события:

```json
{
  "event_id": "evt_9a45b37cf84e94f3",
  "type": "payment.succeeded",
  "created_at": "2026-12-16T18:30:00.000Z",
  "object": { "id": "pay_1b8c69bbbb04addf", "status": "succeeded", "paid": true, "amount": { "value": "2190.00", "currency": "RUB" }, "...": "..." }
}
```

Типы событий: `payment.succeeded`, `payment.canceled`, `payment.updated`, `refund.succeeded`, `refund.canceled`, `refund.updated` (неизвестные типы подтверждаются кодом 200 и игнорируются).

### Проверка на стороне магазина

1. Подпись считается по **сырому телу запроса** (`express.text({ type: '*/*' })`), а не по пересобранному JSON.
2. Обязательны `X-Timestamp` и `X-Signature`; метка времени должна отличаться от текущей не более чем на **300 секунд** (защита от replay).
3. Сравнение подписи выполняется за постоянное время (`crypto.timingSafeEqual`).
4. Если передан `X-Event-Id`, он должен совпадать с `event_id` в теле.
5. Тело должно быть корректным JSON с полями `type` и `object`.

Ответы магазина:

| Ситуация | HTTP | Тело / действие |
| --- | --- | --- |
| Событие обработано, продублировано или проигнорировано по бизнес-правилам | `200` | `{ ok: true, result, status, eventId }` |
| Ошибка проверки подписи/структуры | `401` | `{ ok: false, error, code }`; запись в журнал `webhook_events` со `status='rejected'`, `signature_valid=0` |
| Ошибка шлюза при обработке | `502` | `{ ok: false, error, code }` |

Возможные значения `result`:

| `result` | `status` | Смысл |
| --- | --- | --- |
| `paid` | `processed` | Платёж успешен, заказ оплачен, ключи выданы |
| `already_succeeded` | `processed` | Платёж уже был успешен (повторное событие с новым `event_id`), изменений нет |
| `canceled` | `processed` | Платёж отменён, заказ переведён в `payment_failed` |
| `already_canceled` | `processed` | Платёж уже отменён |
| `pending` | `processed` | Промежуточный статус, заказ не меняется |
| `duplicate` | `duplicate` | `event_id` уже обрабатывался — событие не применяется повторно |
| `amount_mismatch` | `rejected` | Сумма или валюта не совпадают с платежом/заказом — заказ не оплачивается |
| `state_conflict` | `ignored` | Недопустимый переход (успех после отмены или отмена после успеха) — игнорируется |
| `unknown_payment`, `unknown_refund`, `malformed_event`, `unknown_status`, `unknown_event_type` | `ignored` | Событие не относится к известным объектам или не поддерживается |
| `refunded` / `already_succeeded` | `processed` | Возврат выполнен; при полной сумме заказ переходит в `refunded` |
| `refund_canceled` | `processed` | Возврат отменён шлюзом, заказ возвращается из `refund_pending` в `paid` |

### Доставка и повторы (эмулятор)

- Обычный вебхук отправляется с задержкой `WEBHOOK_DELAY_MS` (по умолчанию 700 мс).
- При неответе `2xx` выполняются повторы с паузами `WEBHOOK_RETRY_DELAYS_MS` (500, 1500, 3000, 6000 мс), таймаут запроса — `WEBHOOK_TIMEOUT_MS`.
- Сценарий «дубль вебхука» отправляет одно и то же событие (тот же `event_id`) дважды с интервалом `duplicateWebhookGapMs`.
- Сценарий «задержанный вебхук» отправляет событие через `delayedWebhookMs` (4 с по умолчанию) — магазин успевает подтвердить оплату сверкой раньше.
- Сценарий «потерянный вебхук» не отправляет событие вовсе.

## 5. Идемпотентность и конкурентность

| Механизм | Где | Как работает |
| --- | --- | --- |
| Идемпотентность вебхуков | Таблица `webhook_events`, уникальный индекс `(provider, event_id)` | Перед применением события проверяется наличие `event_id` в транзакции; повтор возвращает `duplicate` и ничего не меняет |
| Идемпотентность создания платежа | Ключ `zshop-<public_id>-<номер попытки>` | Ожидающий платёж с `confirmation_url` переиспользуется; на стороне шлюза одинаковый `Idempotence-Key` с теми же параметрами возвращает тот же платёж, с другими — `409` |
| Идемпотентность возврата | Ключ `return-<id заявки>` или `order-<id>-refund-<n>` | Повторный вызов возвращает уже созданный возврат и не списывает деньги дважды |
| Блокировка по заказу | `withLock('order:<id>')` в `PaymentService` | Сериализует создание платежа, сверку, одобрение возврата и прямой возврат для одного заказа |
| Транзакции | `transaction(db, fn)` | Изменение платежа, заказа, остатков, ключей и записи события применяются атомарно |
| Защита от двойной выдачи ключей | `fulfillOrder` | Проверяет статус заказа и уже выданное количество ключей по позиции; добавляет только недостающие |

## 6. Статусы заказа

```
                 ┌────────────────────┐
  заказ создан → │  awaiting_payment  │
                 └─────┬────────┬─────┘
          вебхук/сверка│        │ оплата не прошла / отмена
                 успех │        ▼
                 ┌─────▼─────┐  ┌────────────────┐
                 │   paid    │  │ payment_failed │ ── повторная оплата → awaiting_payment
                 └─┬───────┬─┘  └────────────────┘
        возврат    │       │ отмена возврата
        по заявке  │       ▲
                   ▼       │
         ┌─────────────────┴──┐
         │   refund_pending   │
         └─────────┬──────────┘
         возврат   │  отклонение заявки → paid
         выполнен  ▼
              ┌──────────┐
              │ refunded │
              └──────────┘
```

| Статус | Подпись в интерфейсе | Описание |
| --- | --- | --- |
| `awaiting_payment` | Ожидает оплаты | Заказ создан, оплата ещё не подтверждена |
| `paid` | Оплачен | Платёж успешен, ключи выданы |
| `payment_failed` | Оплата не прошла | Последняя попытка отклонена или отменена; можно оплатить снова |
| `refund_pending` | Возврат в обработке | Создана заявка на возврат, ожидает решения оператора |
| `refunded` | Возвращён | Возврат выполнен на полную сумму |

Статусы платежа (`payments.status`): `pending`, `waiting_for_capture`, `succeeded`, `canceled`. Статусы возврата (`refunds.status`): `pending`, `succeeded`, `canceled`. Статус заявки (`return_requests.status`): `pending`, `approved`, `rejected`.

Оплатить можно заказ в статусе `awaiting_payment` или `payment_failed`. Повторный `/order/:id/pay` для `paid`, `refund_pending`, `refunded` не создаёт новый платёж.

## 7. Сверка статусов (reconciliation)

`syncOrder(publicId)` — активный опрос шлюза по всем незавершённым платежам и возвратам заказа:

- для каждого платежа в статусе `pending`/`waiting_for_capture` вызывается `adapter.getPayment(gateway_payment_id)`, результат применяется через ту же логику, что и вебхук (`applyPaymentOutcome`);
- для каждого возврата в `pending` — `adapter.getRefund(gateway_refund_id)` и `applyRefundOutcome`;
- ошибки шлюза не роняют страницу: они собираются в `syncErrors` и возвращаются в API статуса.

Сверка запускается:

- при открытии страницы возврата с оплаты `GET /pay/return`;
- при каждом опросе `GET /api/orders/:publicId/status` (клиент `pay-return.js` опрашивает её каждые 2,5 с первые минуту, затем каждые 6 с);
- кнопкой «Проверить статус» на странице заказа (`POST /order/:publicId/sync`);
- кнопкой «Сверить со шлюзом» в карточке заказа админки (`POST /admin/orders/:id/sync`).

Такой подход закрывает сценарии потери вебхука (`...0119`), задержки (`...0127`) и дублирования (`...0101`).

## 8. Возвраты

1. Покупатель (владелец заказа, статус `paid`) на странице заказа указывает причину и комментарий → `POST /order/:publicId/return` → `PaymentService.requestReturn`.
2. Создаётся заявка `return_requests` в статусе `pending`, заказ переходит в `refund_pending`. Повторная заявка по этому заказу отклоняется.
3. Оператор в админке (`/admin/returns`) одобряет или отклоняет заявку:
   - **Одобрение** → `approveReturn`: `createRefundForOrder` вызывает `adapter.createRefund` на невозвращённый остаток с `Idempotence-Key = return-<id заявки>`, сохраняет возврат; заявка становится `approved` (или остаётся `pending` до подтверждения шлюзом), заказ при полном возврате — `refunded`.
   - **Отклонение** → `rejectReturn`: заявка `rejected`, заказ возвращается в `paid`.
4. Администратор также может оформить возврат напрямую из карточки заказа (`POST /admin/orders/:id/refund`) — без заявки покупателя.
5. Событие `refund.succeeded` от шлюза подтверждает возврат; повторное событие даёт `already_succeeded`.

Возврат выполняется на сумму, которая ещё не возвращена по заказу (`reservedRefundedSum` учитывает возвраты в статусах `succeeded` и `pending`). Ключи активации после возврата в базе сохраняются для истории заказа.

## 9. Интерфейс адаптера

`src/runtime.js` → `buildAdapter(config)` возвращает объект:

| Метод | Вход | Выход (нормализованный) |
| --- | --- | --- |
| `name` | — | `'emulator'` или `'yookassa'` |
| `createPayment` | `{ amountKopecks, currency, description, returnUrl, metadata, idempotenceKey }` | `{ id, status, paid, amountKopecks, currency, metadata, confirmationUrl, errorCode, errorMessage, raw }` |
| `getPayment` | `gatewayPaymentId` | то же |
| `createRefund` | `{ gatewayPaymentId, amountKopecks, currency, reason, idempotenceKey }` | `{ id, paymentId, status, amountKopecks, currency, reason, raw }` |
| `getRefund` | `gatewayRefundId` | то же |
| `verifyWebhook` | `{ headers, rawBody }` | `{ eventId, type, payment?, refund?, raw }`; ошибки — `WebhookVerificationError` |

Ошибки сети, таймауты и HTTP-ошибки шлюза преобразуются в `PaymentGatewayError` с полями `code`, `retryable`, `httpStatus`.

### Особенности адаптера ЮKassa

- Авторизация — HTTP Basic (`shopId:secretKey`), заголовок `Idempotence-Key` для `POST /payments` и `POST /refunds`.
- Эндпоинты: `POST /payments`, `GET /payments/:id`, `POST /refunds`, `GET /refunds/:id` относительно `YOOKASSA_BASE_URL` (по умолчанию `https://api.yookassa.ru/v3`).
- `cancellation_details.reason` маппится в `errorCode`, текст ошибки — `Платёж отклонён: <reason>`.
- **Вебхуки ЮKassa не подписываются**, поэтому адаптер не доверяет телу уведомления: он извлекает `object.id`, перезапрашивает объект через `getPayment`/`getRefund` и строит событие по авторитетному ответу API. Подделанный `payment.succeeded` в теле при фактическом статусе `pending` превращается в `payment.updated` и не оплачивает заказ.

### Переключение на ЮKassa

```env
PAYMENT_PROVIDER=yookassa
YOOKASSA_SHOP_ID=123456
YOOKASSA_SECRET_KEY=live_xxxxxxxxxxxxxxxx
YOOKASSA_BASE_URL=https://api.yookassa.ru/v3
```

В личном кабинете ЮKassa укажите URL уведомлений `https://<ваш-домен>/api/payments/webhook` (события `payment.succeeded`, `payment.canceled`, `refund.succeeded`). Остальной код магазина менять не требуется.

## 10. HTTP-маршруты магазина, связанные с оплатой

| Маршрут | Назначение |
| --- | --- |
| `POST /order/:publicId/pay` | Создать (или переиспользовать) платёж и получить редирект на `confirmation_url` |
| `GET /order/:publicId` | Страница заказа: статус, таймлайн, ключи, форма возврата |
| `POST /order/:publicId/sync` | Ручная сверка со шлюзом |
| `GET /pay/return` | Страница возврата с оплаты: сверка и опрос статуса |
| `GET /api/orders/:publicId/status` | JSON статуса: `{ ok, publicId, status, statusLabel, tone, paid, paymentStatus, paymentStatusLabel, paymentError, keys[], syncErrors[], updatedAt }` |
| `POST /order/:publicId/return` | Заявка на возврат (только владелец) |
| `POST /api/payments/webhook` | Приём вебхуков шлюза (без CSRF, с проверкой подписи) |

Доступ к заказу гостя подтверждается секретным `token` (query-параметр или заголовок `X-Order-Token`), который сравнивается за постоянное время. Без корректного токена API статуса отвечает `404`.

## 11. Тестовые карты и сценарии

| Карта | Результат | Что проверяет |
| --- | --- | --- |
| `4242 4242 4242 4242` | `succeeded`, вебхук через `webhookDelayMs` | Штатная оплата |
| `4000 0000 0000 0002` | `canceled`, `insufficient_funds` | Отказ банка и повторная оплата |
| `4000 0000 0000 0069` | `canceled`, `expired_card` | Просроченная карта |
| `4000 0000 0000 0119` | `canceled`, `internal_error`, вебхук не отправляется | Сверка по API после потери вебхука |
| `4000 0000 0000 0127` | `succeeded`, вебхук с задержкой | Сверка раньше вебхука, поздний вебхук → `already_succeeded` |
| `4000 0000 0000 0101` | `succeeded`, вебхук дважды | Идемпотентность по `event_id` |
| Кнопка «Отменить платёж» | `canceled`, `canceled_by_user` | Отмена пользователем |

## 12. Журнал вебхуков

Таблица `webhook_events` хранит все входящие события: `provider`, `event_id`, `type`, `gateway_payment_id`, `gateway_refund_id`, `signature_valid`, `status` (`processing`, `processed`, `ignored`, `duplicate`, `rejected`), `result`, `payload` (усечённое тело), `error`, `received_at`. Просмотр — в админке `/admin/webhooks`, отклонённые записи имеют `signature_valid = 0` и код причины в `result` (`missing_signature_headers`, `bad_signature`, `timestamp_expired`, `event_id_mismatch`, `invalid_payload`).

## 13. Обработка ошибок

| Ситуация | Поведение |
| --- | --- |
| Шлюз недоступен при создании платежа | `PaymentGatewayError` с `code=gateway_unavailable`, `retryable=true`; на странице заказа flash «Не удалось…» |
| Шлюз не ответил вовремя | `gateway_timeout`, `retryable=true` |
| Ошибка API шлюза | Код и сообщение из ответа, `retryable` для 5xx/429 |
| Неверная подпись вебхука | `401`, запись в журнал, заказ не меняется |
| Сумма/валюта не совпадает | Событие сохраняется как `rejected`, заказ не оплачивается |
| Повтор события | `200 duplicate`, без изменений |
| Ошибка шлюза при сверке | Статус не меняется, ошибка возвращается в `syncErrors` |
| Попытка оплатить возвращённый заказ | Flash-ошибка, новый платёж не создаётся |
