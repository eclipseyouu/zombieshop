# 08. Диаграмма состояний заказа

```mermaid
stateDiagram-v2
  [*] --> created: POST /api/orders
  created --> pending: POST /pay, платёж создан
  pending --> processing: платёж processing / delayed
  processing --> pending: возврат к ожиданию
  created --> paid: мгновенное подтверждение
  pending --> paid: webhook/return sync succeeded
  processing --> paid: отложенное подтверждение
  created --> failed: отказ
  pending --> failed: webhook payment.failed
  created --> cancelled: отмена/истечение
  pending --> cancelled: отмена покупателем/админом
  pending --> expired: истечение резерва
  processing --> expired: истечение/отказ провайдера
  created --> expired: истечение резерва
  failed --> pending: повторная оплата (prepareRetry)
  cancelled --> pending: повторная оплата (prepareRetry)
  paid --> fulfilled: все ключи выданы
  paid --> fulfilled: повтор выдачи после пополнения склада
  paid --> refund_pending: подана заявка на возврат
  fulfilled --> refund_pending: подана заявка на возврат
  refund_pending --> refunded: возврат одобрен и выполнен
  refund_pending --> paid: заявка отклонена / ошибка провайдера
  refund_pending --> fulfilled: заявка отклонена / ошибка провайдера
```
