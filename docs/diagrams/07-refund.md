# 07. Схема возврата

```mermaid
sequenceDiagram
  actor U as Покупатель
  actor A as Администратор
  participant S as ZombieShop
  participant DB as БД магазина
  participant P as ZombiePay

  U->>S: POST /order/:publicId/refund (reasonCode, comment)
  S->>DB: INSERT refund_requests (pending), orders -> refund_pending
  S-->>U: заявка создана
  A->>S: GET /admin/refunds
  alt Отклонение
    A->>S: POST /admin/refunds/:id/reject (adminComment)
    S->>DB: refund_requests rejected, admin_comment, orders -> paid/fulfilled
    S-->>A: заказ возвращён в оплаченный статус
  else Одобрение
    A->>S: POST /admin/refunds/:id/approve
    S->>DB: refunds (pending, idempotency_key)
    S->>P: POST /api/v1/payments/:id/refunds (Idempotency-Key, sum)
    alt Провайдер выполнил возврат
      P->>P: gateway_refunds succeeded
      P-->>S: refund succeeded
      S->>DB: refunds succeeded, refund_requests approved, orders refunded
      S-->>A: успех
    else Ошибка провайдера / simulate_failure
      P-->>S: ошибка или refund failed
      S->>DB: refunds failed, orders -> refund_pending, заявка доступна для повтора
      S-->>A: сообщение об ошибке, можно повторить
    end
  end
```
