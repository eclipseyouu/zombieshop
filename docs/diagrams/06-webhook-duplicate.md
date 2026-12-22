# 06. Обработка повторного webhook и повторов доставки

```mermaid
sequenceDiagram
  participant P as ZombiePay
  participant S as ZombieShop
  participant DB as БД магазина

  Note over P: Сценарий duplicate_webhook: два события с одним event_id
  P->>S: POST /api/webhooks/zombiepay (event_id = evt_1)
  S->>S: проверка HMAC и timestamp
  S->>DB: SELECT webhook_processed_events WHERE event_id = evt_1
  DB-->>S: найдено
  S-->>P: 200 { status: duplicate }
  Note over S,DB: заказ и выдача не изменяются

  Note over P: Первая доставка нового события evt_2
  P->>S: POST /api/webhooks/zombiepay (event_id = evt_2)
  S->>S: проверка HMAC
  S->>S: GET /api/v1/payments/:id (сверка)
  S->>DB: транзакция: применение статуса + INSERT webhook_processed_events(evt_2)
  S-->>P: 200 { status: processed }
  P->>S: повтор evt_2 (сеть потеряла ответ)
  S->>DB: evt_2 уже обработан
  S-->>P: 200 { status: duplicate }
```

```mermaid
sequenceDiagram
  participant P as ZombiePay
  participant S as ZombieShop

  Note over P: Сценарий retry_webhook / ошибка магазина
  P->>S: POST webhook (неверная подпись)
  S-->>P: 401 { status: invalid_signature }
  Note over P: gateway_webhook_events: attempts += 1, next_attempt_at += retryDelay
  P->>S: POST webhook (корректная подпись, attempt 2)
  S-->>P: 200 { status: processed }
  Note over P: статус delivered, last_status_code = 200
```
