# 10. Архитектура платёжных провайдеров

```mermaid
flowchart TB
  subgraph Shop["ZombieShop"]
    PayService["PaymentService"]
    RefundService["RefundService"]
    Interface["Интерфейс провайдера: createPayment, getPayment, cancelPayment, refundPayment"]
    Registry["createProvider / providers registry"]
    ZP["ZombiePayProvider"]
    YK["YooKassaProvider"]
  end

  subgraph External["Внешние сервисы"]
    ZombiePay["ZombiePay API /api/v1"]
    YooKassa["YooKassa API"]
  end

  PayService --> Registry
  RefundService --> Registry
  Registry --> Interface
  Interface --> ZP
  Interface --> YK
  ZP -->|"HTTP + Bearer + Idempotency-Key"| ZombiePay
  YK -->|"HTTP Basic shopId/secretKey"| YooKassa
  ZombiePay -->|"HMAC webhook"| PayService
```
