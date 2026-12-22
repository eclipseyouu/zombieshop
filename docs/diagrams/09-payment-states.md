# 09. Диаграмма состояний платежа

```mermaid
stateDiagram-v2
  [*] --> created: PaymentService.payOrder
  created --> pending: ответ шлюза pending
  created --> processing: ответ шлюза processing
  created --> succeeded: мгновенный успех
  created --> failed: ошибка создания
  pending --> processing: delayed
  pending --> succeeded: webhook payment.succeeded
  pending --> failed: webhook payment.failed
  pending --> cancelled: webhook payment.cancelled / cancel
  pending --> expired: webhook payment.expired / истечение
  processing --> succeeded: отложенное подтверждение
  processing --> failed: отказ банка
  processing --> cancelled: отмена
  processing --> expired: истечение
  failed --> [*]
  cancelled --> [*]
  expired --> [*]
  succeeded --> [*]
```

```mermaid
stateDiagram-v2
  state "Платёж ZombiePay" as GP {
    [*] --> pending: createPayment
    pending --> processing: checkout scenario delayed
    pending --> succeeded: checkout success
    pending --> failed: declined / insufficient_funds
    pending --> cancelled: cancelled
    pending --> expired: expired
    processing --> succeeded: delayed timer
    processing --> failed: отказ
    processing --> expired: истечение
  }
```
