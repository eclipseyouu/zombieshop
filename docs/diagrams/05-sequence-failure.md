# 05. Последовательность неуспешной оплаты и повторной попытки

```mermaid
sequenceDiagram
  actor U as Покупатель
  participant S as ZombieShop
  participant DB as БД магазина
  participant P as ZombiePay

  U->>S: POST /api/orders/:publicId/pay
  S->>P: POST /api/v1/payments
  P-->>S: confirmation_url
  U->>P: checkout, scenario = declined
  P->>P: payment failed (card_declined)
  P->>S: webhook payment.failed
  S->>P: GET /api/v1/payments/:id (сверка)
  P-->>S: status failed, amount совпадает
  S->>DB: payments failed, orders failed, резерв released, промокод released
  S-->>P: 200 processed
  P-->>U: redirect на страницу заказа
  U->>S: видит статус failed и кнопку «Повторить оплату»

  U->>S: POST /api/orders/:publicId/pay (повтор)
  S->>DB: prepareRetry: резерв active, промокод reserved, новый payment (created)
  S->>P: POST /api/v1/payments (новый Idempotency-Key)
  P-->>S: новый confirmation_url
  U->>P: checkout, scenario = success
  P->>S: webhook payment.succeeded
  S->>DB: markPaid, выдача ключей, orders fulfilled
  S-->>P: 200 processed
```
