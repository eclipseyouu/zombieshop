# 04. Последовательность успешной покупки

```mermaid
sequenceDiagram
  actor U as Покупатель
  participant S as ZombieShop
  participant DB as БД магазина
  participant P as ZombiePay
  participant GDB as БД шлюза

  U->>S: POST /api/orders (Idempotency-Key, email, промокод)
  S->>DB: транзакция: orders, order_items, резерв, promo_usages
  DB-->>S: заказ ZMB-YYYY-NNNNN (public_id)
  S-->>U: 201 { order, redirectUrl }
  U->>S: POST /api/orders/:publicId/pay
  S->>DB: payments (created)
  S->>P: POST /api/v1/payments (Bearer, Idempotency-Key)
  P->>GDB: gateway_payments (pending)
  P-->>S: { id, status: pending, confirmation_url }
  S->>DB: payments + orders (pending), confirmation_url
  S-->>U: confirmation_url
  U->>P: GET /checkout/:token
  P-->>U: страница оплаты
  U->>P: POST /checkout/:token/pay { scenario: success }
  P->>GDB: платёж succeeded
  P->>GDB: enqueue gateway_webhook_events
  P-->>U: redirect_url → /payment/return?order=...
  U->>S: GET /payment/return?order=...
  S->>P: GET /api/v1/payments/:id (сверка)
  P-->>S: status succeeded
  S->>DB: markPaid → deliveries, reserves fulfilled, order fulfilled
  S-->>U: страница заказа с ключами
  P->>S: POST /api/webhooks/zombiepay (HMAC)
  S->>P: GET /api/v1/payments/:id (обязательная сверка)
  S->>DB: дедупликация, сверка суммы, применение статуса
  S-->>P: 200 { status: processed / already_processed }
```
