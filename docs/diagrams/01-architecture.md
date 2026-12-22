# 01. Архитектура приложения

```mermaid
flowchart LR
  subgraph Client["Браузер"]
    UI["Страницы ZombieShop (EJS)"]
    JS["/js/app.js"]
    GWUI["Страница оплаты ZombiePay"]
  end

  subgraph Shop["ZombieShop :3000"]
    Routes["Маршруты src/routes/*"]
    Middleware["Middleware: сессии, CSRF, безопасность, flash"]
    Services["Сервисы: Order, Cart, Payment, Delivery, Refund, ..."]
    Repos["Репозитории src/repositories/*"]
    ShopDB[("SQLite data/zombieshop.db")]
    Scheduler["Планировщик src/jobs/scheduler.js"]
    Provider["Провайдеры платежей"]
  end

  subgraph Gateway["ZombiePay :4000"]
    GApp["Express: checkout, dashboard, API"]
    GService["GatewayService"]
    GWorker["Воркер доставки webhook"]
    GDB[("SQLite data/zombiepay.db")]
  end

  UI --> Routes
  JS --> Routes
  Routes --> Middleware --> Services --> Repos --> ShopDB
  Scheduler --> Services
  Services --> Provider
  Provider -->|"POST /api/v1/payments, refunds, GET /payments/:id"| GApp
  GWUI --> GApp
  GApp --> GService --> GDB
  GWorker --> GService
  GWorker -->|"POST /api/webhooks/zombiepay (HMAC-подпись)"| Routes
  Routes -->|"302 на confirmation_url"| GWUI
```
