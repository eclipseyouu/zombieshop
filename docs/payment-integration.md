# Интеграция с платёжным шлюзом

Документ описывает полный путь оплаты в ZombieShop: от создания заказа до выдачи товара и возврата. Провайдер по умолчанию — `zombiepay`; взаимодействие идёт через `PaymentService` и интерфейс провайдера (`src/payments/providers.js`).

## 1. Создание заказа

1. Браузер отправляет `POST /api/orders` с `Idempotency-Key`, `email`, `customerName` и (необязательно) `promoCode`.
2. `OrderService.createOrder` в транзакции:
   - проверяет корзину и остатки;
   - пересчитывает `subtotal`, скидку промокода и `total` на сервере в копейках;
   - создаёт `orders`, `order_items`, запись `order_history`;
   - создаёт/обновляет `inventory_reservations` и увеличивает `product_variants.reserved`;
   - резервирует использование промокода (`promo_usages.status = 'reserved'`);
   - фиксирует `reserve_expires_at = now + ORDER_RESERVATION_MINUTES`.
3. Повторный запрос с тем же `Idempotency-Key` возвращает существующий заказ (`200`, `reused: true`) без повторного применения промокода и без создания нового резерва.
4. Если склад в режиме `inventory` не может покрыть количество, возвращается ошибка; при `demo` остаток считается бесконечным.

Статус нового заказа — `created`.

## 2. Создание платежа

`POST /api/orders/:publicId/pay` вызывает `PaymentService.payOrder`:

1. Проверяет допустимость оплаты: разрешены статусы `created`, `pending`, `processing`, `failed`, `cancelled`; для `expired/paid/fulfilled/refunded` возвращается `409 ORDER_NOT_PAYABLE`.
2. Если уже есть платёж в статусе `pending`/`processing` с `confirmation_url` и `provider_payment_id`, возвращает его (`resumed: true`) без создания нового платежа.
3. Для повторной оплаты (`failed/cancelled`) вызывает `OrderService.prepareRetry`: продлевает окно резерва, восстанавливает резерв (`released → active`) и использование промокода (`released → reserved`).
4. Создаёт запись `payments` со статусом `created` и уникальным `idempotency_key` вида `pay_<order_public_id>_<random>`.
5. Вызывает `provider.createPayment({ order, idempotencyKey, returnUrl })`:
   - `ZombiePayProvider` → `POST {ZOMBIEPAY_URL}/api/v1/payments` с Bearer-ключом и `Idempotency-Key`; тело: `amount` (копейки), `currency: "RUB"`, `order_number`, `description`, `return_url`, `metadata { order_public_id, order_id }`;
   - `YooKassaProvider` → `POST {YOOKASSA_API_URL}/payments` с HTTP Basic (`shopId:secretKey`) и `Idempotency-Key`; тело: `amount.value` в рублях строкой, `currency: "RUB"`, `capture: true`, `confirmation.type: "redirect"`, `return_url`, `description`, `metadata { order_public_id, order_id, order_number, is_test }`;
   - провайдер возвращает `{ id, status, confirmation_url }` (у ЮKassa статус `succeeded` может прийти уже в ответе на создание).
6. Сохраняет `provider_payment_id`, `confirmation_url`, нормализованный статус платежа и заказа (`pending`/`processing`, либо терминальный при мгновенном ответе), пишет историю.
7. Возвращает `confirmation_url` (страница checkout ZombiePay).

Ошибки сети/таймаута преобразуются в `AppError`: `PAYMENT_PROVIDER_UNAVAILABLE` (HTTP 502) или `PAYMENT_PROVIDER_NOT_CONFIGURED` (503), платёж помечается `failed`; при неудачном создании повторного платежа резерв и промокод снова освобождаются. Заказ можно оплатить повторно.

## 3. Перенаправление и оплата в ZombiePay

- Браузер открывает `GET /checkout/:token` (токен из `confirmation_url`).
- Пользователь выбирает сценарий (`success`, `declined`, `insufficient_funds`, `cancelled`, `expired`, `delayed`, `duplicate_webhook`, `retry_webhook`) и нажимает «Оплатить».
- `POST /checkout/:token/pay` в ZombiePay применяет сценарий:
  - успешные и отказные сценарии сразу фиксируют итоговый статус (`succeeded`/`failed`/`cancelled`/`expired`) и ставят webhook-событие в очередь;
  - `delayed` переводит платёж в `processing` и планирует финализацию через `ZOMBIEPAY_DELAYED_MS`;
  - `duplicate_webhook` создаёт два события с одинаковым `event_id`;
  - `retry_webhook` первое событие отправляет с некорректной подписью, повтор — с корректной.
- После ответа страница перенаправляет в магазин на `return_url` (страница заказа с `?payment=return`).

## 4. Получение webhook

Маршрут `POST /api/webhooks/zombiepay` смонтирован **до** сессии и CSRF, принимает сырое тело (`express.json({ verify })`, лимит 1 МБ).

Заголовки:

- `X-ZombiePay-Signature` — `HMAC-SHA256(webhookSecret, "<timestamp>.<rawBody>")` в hex;
- `X-ZombiePay-Timestamp` — Unix-секунды;
- `X-ZombiePay-Event-Id` — идентификатор события;
- `X-ZombiePay-Attempt` — номер попытки.

## 5. HMAC-проверка

`PaymentService.verifySignature(rawBody, headers)`:

1. Проверяет наличие секрета `ZOMBIEPAY_WEBHOOK_SECRET`; если не задан — `webhook_secret_not_configured`.
2. Проверяет наличие подписи и timestamp.
3. Проверяет окно: `|now - timestamp| <= WEBHOOK_TOLERANCE_SECONDS` (по умолчанию 300 с).
4. Вычисляет ожидаемую подпись и сравнивает через `crypto.timingSafeEqual`.
5. При любой ошибке → HTTP **401** `{ received: false, status: "invalid_signature" }`, запись в `webhook_events` с `signature_valid = 0`, `result = "invalid_signature"`.

## 6. Дедупликация и сверка статуса

После успешной проверки подписи:

1. Извлекаются `eventId`, `type`, `data.payment.id`, `order_number`, `attempts`.
2. Если `eventId` уже есть в `webhook_processed_events` → `200 { status: "duplicate" }`, запись `duplicate`; состояние не меняется.
3. Некорректный payload (нет `type` или `data.payment.id`) → `400 invalid_payload`.
4. Событие не типа `payment.*` → `200 ignored`.
5. Обязательная сверка: `provider.getPayment(providerPaymentId)`.
   - Ошибка/404/таймаут → `502 verification_failed`; ZombiePay повторит доставку.
6. В транзакции:
   - повторно проверяется дедупликация;
   - платёж ищется по `(provider, provider_payment_id)` или по номеру заказа;
   - если платёж не найден в БД магазина → `200 ignored` с `reason: "payment_not_found"` (шлюз прекращает повторы);
   - `verifyRemoteAgainstLocal` сверяет:
     - сумму (`payment.amount === remote.amount`) — иначе `AppError PAYMENT_AMOUNT_MISMATCH` → `400 rejected`;
     - валюту (`RUB`) — иначе `PAYMENT_CURRENCY_MISMATCH`;
     - номер заказа, если провайдер его вернул — иначе `PAYMENT_ORDER_MISMATCH`;
     - статус должен быть допустимым;
   - `applyRemotePayment` применяет статус:
     - `succeeded` → `OrderService.markPaid` (`paid`), `fulfillPaidOrder` (выдача); заказ становится `fulfilled` или остаётся `paid` при нехватке ключей;
     - `failed` → `OrderService.markFailed` (`failed`), резерв освобождается;
     - `cancelled`/`expired` → `OrderService.cancelOrder` (`cancelled`/`expired`), резерв освобождается, промокод освобождается;
     - `processing` → заказ `processing`;
   - `webhook_processed_events` пополняется `event_id`;
   - пишется `webhook_events` (`processed`).

Повторная доставка того же события после первого успешного применения вернёт `duplicate`; повторное списание/выдача невозможны.

## 7. Выдача товара

`DeliveryService.fulfillOrder` вызывается из `OrderService.fulfillPaidOrder` внутри транзакции:

- Для каждой позиции заказа создаётся `quantity` записей `deliveries` с уникальным `key_code`.
- В режиме `inventory` ключи атомарно выбираются из `inventory_keys` (`status = 'available' AND variant_id = ?`), помечаются `delivered`, привязываются к заказу; при нехватке оставшиеся единицы не выдаются.
- В режиме `demo` генерируется код формата `ZMB-XXXX-XXXX-XXXX`.
- Резерв переводится в `fulfilled`, `product_variants.reserved` уменьшается, `stock` уменьшается.
- Заказ переходит в `fulfilled`, только когда выданы все единицы; иначе остаётся `paid`.
- Администратор может повторить выдачу кнопкой «Повторить выдачу» после пополнения склада.

Неоплаченный заказ не вызывает `fulfillOrder`; ключи недоступны до статуса `paid/fulfilled`.

## 8. Возвраты

1. Покупатель отправляет форму на странице заказа (`POST /order/:publicId/refund`) с `reasonCode` и комментарием. Создаётся `refund_requests` (`pending`), заказ переводится в `refund_pending`; частичный уникальный индекс не даёт создать вторую активную заявку. Причина и ограничения описаны в `docs/database.md`.
2. Администратор в `/admin/refunds` одобряет или отклоняет заявку.
3. При одобрении `RefundService.approveRequest`:
   - находит успешный платёж заказа;
   - создаёт `refunds` (`pending`, уникальный `idempotency_key`);
   - вызывает `provider.refundPayment(providerPaymentId, { amount, idempotencyKey, reason, simulateFailure })`;
   - при успехе: `refunds.status = 'succeeded'`, `refund_requests.status = 'approved'`, заказ → `refunded`, резерв/остатки не восстанавливаются (товар цифровой), пишется история;
   - при ошибке провайдера: `refunds.status = 'failed'`, заказ остаётся `refund_pending`, заявка доступна для повтора, показывается сообщение; ошибка не ломает страницу.
4. При отклонении: `refund_requests.status = 'rejected'`, `admin_comment` сохраняется, заказ возвращается в `fulfilled` или `paid` (`OrderService.restoreStatusAfterRefund`).
5. Повторный возврат того же платежа предотвращается проверкой существующих успешных возвратов и идемпотентным ключом.

## 9. Тестовая оплата

Кнопка «ТЕСТ ОПЛАТА» на `/checkout` (одна на странице) отправляет `POST /api/orders` с `testPayment: true` и отдельным `testIdempotencyKey`. `OrderService` создаёт заказ с `is_test=1`, `total = min(TEST_PAYMENT_AMOUNT, subtotal)` (в копейках), `discount = subtotal - total`, пропускает промокод и проверку обязательных ключей склада, создаёт платёж `provider='test'` со статусом `succeeded` и в той же транзакции вызывает `markPaid`, выдавая тестовые коды. Реальные ключи склада не расходуются. Тестовые заказы не входят в статистику выручки и запрещены к возврату (`REFUND_NOT_ALLOWED`).

## 10. Альтернативный провайдер ЮKassa

При `PAYMENT_PROVIDER=yookassa` используются ключи `YOOKASSA_SHOP_ID`/`YOOKASSA_SECRET_KEY`, адрес API `YOOKASSA_API_URL` и публичный `YOOKASSA_RETURN_URL`. Webhook `POST /api/webhooks/yookassa` не доверяет телу уведомления: статус, сумма, валюта, получатель и `metadata.order_number` сверяются через `getPayment`. Возврат выполняется через `POST /refunds`. Полная инструкция и ограничения — в `docs/yookassa.md`.

## 11. Обработка ошибок

| Ситуация | Ответ магазина |
| --- | --- |
| Шлюз недоступен/таймаут | `502 PAYMENT_PROVIDER_UNAVAILABLE` (или `503 PAYMENT_PROVIDER_NOT_CONFIGURED`, если не задан ключ) |
| Шлюз вернул ошибку | `502 PAYMENT_PROVIDER_ERROR` с деталями статуса/кода провайдера |
| Webhook: неверная/просроченная подпись | `401 invalid_signature` |
| Webhook: битый JSON | `400 INVALID_JSON` |
| Webhook: нет обязательных полей | `400 invalid_payload` |
| Webhook: сумма/валюта/номер не совпали | `400 rejected` |
| Webhook: провайдер недоступен при сверке | `502 verification_failed` (повтор доставки) |
| Webhook: неизвестный платёж | `200 ignored` (`payment_not_found`) |
| Повтор webhook | `200 duplicate` |
| Заказ нельзя оплатить | `409 ORDER_NOT_PAYABLE` |
| Повторная оплата `failed/cancelled` | Разрешена, резерв восстанавливается |
| Слишком большое тело | `413 PAYLOAD_TOO_LARGE` |

## 12. Диаграммы

См. `docs/diagrams/04-sequence-success.md`, `05-sequence-failure.md`, `06-webhook-duplicate.md`, `08-order-states.md`, `09-payment-states.md`.
