# База данных

Проект использует две независимые базы SQLite:

- `data/zombieshop.db` — магазин (`src/database/schema.sql`, миграции `src/database/migrations/001_initial.sql`);
- `data/zombiepay.db` — платёжный шлюз (`zombiepay/schema.sql`).

Обе базы работают в режиме WAL с `PRAGMA foreign_keys = ON` и `busy_timeout = 5000`. Все денежные суммы хранятся целыми числами в копейках. Даты — строки ISO 8601 (`TEXT`).

## 1. Таблицы магазина

### 1.1. Служебные и пользователи

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `migrations` | `id INTEGER`, `name TEXT`, `applied_at TEXT` | PK `id`; UNIQUE `name` |
| `users` | `id INTEGER`, `name TEXT`, `email TEXT`, `password_hash TEXT`, `role TEXT`, `is_blocked INTEGER`, `created_at TEXT`, `updated_at TEXT` | PK `id`; UNIQUE `email` (NOCASE); CHECK `role IN ('user','operator','admin')` |
| `sessions` | `id TEXT`, `user_id INTEGER`, `csrf_token TEXT`, `created_at TEXT`, `expires_at TEXT`, `last_seen_at TEXT` | PK `id`; FK `user_id → users(id) ON DELETE SET NULL`; индексы `idx_sessions_user`, `idx_sessions_expires` |
| `settings` | `key TEXT`, `value TEXT`, `updated_at TEXT` | PK `key` |
| `admin_logs` | `id INTEGER`, `admin_id INTEGER`, `action TEXT`, `entity_type TEXT`, `entity_id TEXT`, `details TEXT`, `created_at TEXT` | PK `id`; FK `admin_id → users(id) ON DELETE SET NULL` |

### 1.2. Каталог

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `categories` | `id INTEGER`, `slug TEXT`, `name TEXT`, `icon TEXT`, `color TEXT`, `description TEXT`, `sort_order INTEGER`, `created_at TEXT`, `updated_at TEXT` | PK `id`; UNIQUE `slug` |
| `products` | `id INTEGER`, `slug TEXT`, `category_id INTEGER`, `name TEXT`, `short_description TEXT`, `description TEXT`, `activation_instructions TEXT`, `included TEXT`, `brand_key TEXT`, `brand_mark TEXT`, `color1 TEXT`, `color2 TEXT`, `watermark TEXT`, `is_hit INTEGER`, `is_new INTEGER`, `is_active INTEGER`, `sort_order INTEGER`, `search_text TEXT`, `created_at TEXT`, `updated_at TEXT` | PK `id`; UNIQUE `slug`; FK `category_id → categories(id)`; индексы `idx_products_category`, `idx_products_active`, `idx_products_hit`, `idx_products_new` |
| `product_variants` | `id INTEGER`, `product_id INTEGER`, `title TEXT`, `variant_type TEXT`, `duration_months INTEGER`, `nominal INTEGER`, `price INTEGER`, `old_price INTEGER`, `stock INTEGER`, `reserved INTEGER`, `is_active INTEGER`, `sort_order INTEGER`, `created_at TEXT`, `updated_at TEXT` | PK `id`; FK `product_id → products(id) ON DELETE CASCADE`; UNIQUE `(product_id, title)`; CHECK `variant_type IN ('subscription','denomination')`, `price >= 0`, `reserved >= 0`; индекс `idx_variants_product` |

### 1.3. Корзина и избранное

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `carts` | `id INTEGER`, `user_id INTEGER`, `session_id TEXT`, `promo_code TEXT`, `created_at TEXT`, `updated_at TEXT` | PK `id`; UNIQUE `user_id`, UNIQUE `session_id`; FK `user_id → users(id) ON DELETE CASCADE`; CHECK `user_id IS NOT NULL OR session_id IS NOT NULL` |
| `cart_items` | `id INTEGER`, `cart_id INTEGER`, `variant_id INTEGER`, `quantity INTEGER`, `created_at TEXT`, `updated_at TEXT` | PK `id`; FK `cart_id → carts(id) ON DELETE CASCADE`, `variant_id → product_variants(id)`; UNIQUE `(cart_id, variant_id)`; CHECK `quantity > 0`; индекс `idx_cart_items_cart` |
| `favorites` | `id INTEGER`, `user_id INTEGER`, `session_id TEXT`, `product_id INTEGER`, `created_at TEXT` | PK `id`; FK `user_id → users(id) ON DELETE CASCADE`, `product_id → products(id) ON DELETE CASCADE`; UNIQUE `(user_id, product_id)` и `(session_id, product_id)`; индексы `idx_favorites_user`, `idx_favorites_session` |

### 1.4. Заказы и платежи

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `orders` | `id INTEGER`, `public_id TEXT`, `order_number TEXT`, `user_id INTEGER`, `session_id TEXT`, `email TEXT`, `customer_name TEXT`, `status TEXT`, `subtotal INTEGER`, `discount INTEGER`, `total INTEGER`, `currency TEXT`, `promo_code TEXT`, `payment_provider TEXT`, `payment_method TEXT`, `idempotency_key TEXT`, `reserve_expires_at TEXT`, `paid_at TEXT`, `fulfilled_at TEXT`, `cancelled_at TEXT`, `created_at TEXT`, `updated_at TEXT` | PK `id`; UNIQUE `public_id`, UNIQUE `order_number`, UNIQUE `idempotency_key`; FK `user_id → users(id) ON DELETE SET NULL`; CHECK `status IN ('created','pending','processing','paid','fulfilled','failed','cancelled','expired','refund_pending','refunded')`, суммы `>= 0`; индексы `idx_orders_user`, `idx_orders_session`, `idx_orders_status`, `idx_orders_email`, `idx_orders_created` |
| `order_items` | `id INTEGER`, `order_id INTEGER`, `product_id INTEGER`, `variant_id INTEGER`, `product_name TEXT`, `product_slug TEXT`, `variant_title TEXT`, `unit_price INTEGER`, `quantity INTEGER`, `line_total INTEGER`, `created_at TEXT` | PK `id`; FK `order_id → orders(id) ON DELETE CASCADE`, `product_id → products(id)`, `variant_id → product_variants(id)`; CHECK `quantity > 0`; индекс `idx_order_items_order` |
| `order_history` | `id INTEGER`, `order_id INTEGER`, `status TEXT`, `comment TEXT`, `created_at TEXT` | PK `id`; FK `order_id → orders(id) ON DELETE CASCADE`; индекс `idx_order_history_order` |
| `payments` | `id INTEGER`, `order_id INTEGER`, `provider TEXT`, `provider_payment_id TEXT`, `idempotency_key TEXT`, `amount INTEGER`, `currency TEXT`, `status TEXT`, `error_code TEXT`, `error_message TEXT`, `confirmation_url TEXT`, `is_exceptional INTEGER`, `created_at TEXT`, `updated_at TEXT`, `paid_at TEXT` | PK `id`; FK `order_id → orders(id) ON DELETE CASCADE`; UNIQUE `idempotency_key`, UNIQUE `(provider, provider_payment_id)`; CHECK `amount > 0`, `status IN ('created','pending','processing','succeeded','failed','cancelled','expired')`; индексы `idx_payments_order`, `idx_payments_status` |

### 1.5. Склад и выдача

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `inventory_reservations` | `id INTEGER`, `order_id INTEGER`, `variant_id INTEGER`, `quantity INTEGER`, `status TEXT`, `expires_at TEXT`, `created_at TEXT`, `updated_at TEXT` | PK `id`; FK `order_id → orders(id) ON DELETE CASCADE`, `variant_id → product_variants(id)`; UNIQUE `(order_id, variant_id)`; CHECK `quantity > 0`, `status IN ('active','fulfilled','released')`; индекс `idx_reservations_status` |
| `inventory_keys` | `id INTEGER`, `variant_id INTEGER`, `key_code TEXT`, `status TEXT`, `reservation_id INTEGER`, `order_id INTEGER`, `delivered_at TEXT`, `created_at TEXT`, `updated_at TEXT` | PK `id`; FK `variant_id → product_variants(id) ON DELETE CASCADE`, `reservation_id → inventory_reservations(id) ON DELETE SET NULL`, `order_id → orders(id) ON DELETE SET NULL`; UNIQUE `key_code`; CHECK `status IN ('available','reserved','delivered')`; индекс `idx_inventory_keys_variant` |
| `deliveries` | `id INTEGER`, `order_id INTEGER`, `order_item_id INTEGER`, `variant_id INTEGER`, `unit_index INTEGER`, `key_code TEXT`, `inventory_key_id INTEGER`, `created_at TEXT` | PK `id`; FK `order_id → orders(id) ON DELETE CASCADE`, `order_item_id → order_items(id) ON DELETE CASCADE`, `variant_id → product_variants(id)`, `inventory_key_id → inventory_keys(id)`; UNIQUE `key_code`, UNIQUE `(order_item_id, unit_index)`; индекс `idx_deliveries_order` |

### 1.6. Webhook

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `webhook_events` | `id INTEGER`, `event_id TEXT`, `type TEXT`, `payment_id TEXT`, `order_number TEXT`, `provider TEXT`, `signature_valid INTEGER`, `result TEXT`, `error TEXT`, `payload TEXT`, `attempts INTEGER`, `received_at TEXT`, `processed_at TEXT` | PK `id`; индекс `idx_webhook_events_event`; журнал всех доставок: `result` ∈ `processed/duplicate/invalid_signature/rejected/ignored/invalid_payload/error` |
| `webhook_processed_events` | `event_id TEXT`, `type TEXT`, `processed_at TEXT` | PK `event_id`; идемпотентность обработки |

### 1.7. Возвраты

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `refund_requests` | `id INTEGER`, `order_id INTEGER`, `user_id INTEGER`, `email TEXT`, `reason_code TEXT`, `comment TEXT`, `status TEXT`, `admin_comment TEXT`, `created_at TEXT`, `resolved_at TEXT`, `resolved_by INTEGER` | PK `id`; FK `order_id → orders(id) ON DELETE CASCADE`, `user_id → users(id) ON DELETE SET NULL`, `resolved_by → users(id) ON DELETE SET NULL`; CHECK `status IN ('pending','approved','rejected')`; частичный UNIQUE-индекс `idx_refund_requests_one_pending` на `order_id WHERE status='pending'` |
| `refunds` | `id INTEGER`, `refund_request_id INTEGER`, `order_id INTEGER`, `payment_id INTEGER`, `provider TEXT`, `provider_refund_id TEXT`, `idempotency_key TEXT`, `amount INTEGER`, `currency TEXT`, `status TEXT`, `reason TEXT`, `error_message TEXT`, `created_by INTEGER`, `created_at TEXT`, `updated_at TEXT`, `completed_at TEXT` | PK `id`; FK `refund_request_id → refund_requests(id) ON DELETE SET NULL`, `order_id → orders(id) ON DELETE CASCADE`, `payment_id → payments(id)`, `created_by → users(id) ON DELETE SET NULL`; UNIQUE `idempotency_key`, UNIQUE `(provider, provider_refund_id)`; CHECK `amount > 0`, `status IN ('pending','succeeded','failed')`; индекс `idx_refunds_order` |

### 1.8. Промокоды, отзывы, поддержка

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `promo_codes` | `id INTEGER`, `code TEXT`, `discount_type TEXT`, `value INTEGER`, `min_order_amount INTEGER`, `starts_at TEXT`, `ends_at TEXT`, `max_uses INTEGER`, `max_uses_per_user INTEGER`, `is_active INTEGER`, `created_at TEXT`, `updated_at TEXT` | PK `id`; UNIQUE `code` (NOCASE); CHECK `discount_type IN ('percent','fixed')`, `value > 0`, `min_order_amount >= 0` |
| `promo_usages` | `id INTEGER`, `promo_code_id INTEGER`, `order_id INTEGER`, `user_id INTEGER`, `email TEXT`, `discount_amount INTEGER`, `status TEXT`, `created_at TEXT`, `updated_at TEXT` | PK `id`; FK `promo_code_id → promo_codes(id) ON DELETE CASCADE`, `order_id → orders(id) ON DELETE CASCADE`, `user_id → users(id) ON DELETE SET NULL`; UNIQUE `order_id`; CHECK `status IN ('reserved','used','released')`; индекс `idx_promo_usages_code` |
| `reviews` | `id INTEGER`, `product_id INTEGER`, `user_id INTEGER`, `order_id INTEGER`, `rating INTEGER`, `text TEXT`, `status TEXT`, `created_at TEXT`, `updated_at TEXT` | PK `id`; FK `product_id → products(id) ON DELETE CASCADE`, `user_id → users(id) ON DELETE CASCADE`, `order_id → orders(id) ON DELETE SET NULL`; UNIQUE `(user_id, product_id)`; CHECK `rating BETWEEN 1 AND 5`, `status IN ('published','hidden')`; индекс `idx_reviews_product` |
| `support_chats` | `id INTEGER`, `user_id INTEGER`, `session_id TEXT`, `order_id INTEGER`, `subject TEXT`, `status TEXT`, `created_at TEXT`, `updated_at TEXT`, `last_message_at TEXT`, `closed_at TEXT` | PK `id`; FK `user_id → users(id) ON DELETE SET NULL`, `order_id → orders(id) ON DELETE SET NULL`; CHECK `status IN ('open','closed')`; индексы `idx_support_chats_user`, `idx_support_chats_session` |
| `support_messages` | `id INTEGER`, `chat_id INTEGER`, `sender_type TEXT`, `sender_user_id INTEGER`, `body TEXT`, `is_read INTEGER`, `created_at TEXT` | PK `id`; FK `chat_id → support_chats(id) ON DELETE CASCADE`, `sender_user_id → users(id) ON DELETE SET NULL`; CHECK `sender_type IN ('customer','operator','system')`; индекс `idx_support_messages_chat` |

## 2. Таблицы ZombiePay

| Таблица | Поля | Ключи и ограничения |
| --- | --- | --- |
| `gateway_payments` | `id TEXT`, `shop_order_number TEXT`, `shop_order_public_id TEXT`, `amount INTEGER`, `currency TEXT`, `description TEXT`, `return_url TEXT`, `metadata TEXT`, `status TEXT`, `scenario TEXT`, `payment_method TEXT`, `idempotency_key TEXT`, `error_code TEXT`, `error_message TEXT`, `confirmation_token TEXT`, `created_at TEXT`, `updated_at TEXT`, `expires_at TEXT`, `paid_at TEXT`, `finalized_at TEXT`, `finalize_at TEXT` | PK `id`; UNIQUE `idempotency_key`, UNIQUE `confirmation_token`; CHECK `amount > 0`, `status IN ('pending','processing','succeeded','failed','cancelled','expired')`, `scenario IN ('success','declined','insufficient_funds','cancelled','expired','delayed','duplicate_webhook','retry_webhook')`; индексы `idx_gateway_payments_status`, `idx_gateway_payments_order` |
| `gateway_refunds` | `id TEXT`, `payment_id TEXT`, `amount INTEGER`, `currency TEXT`, `reason TEXT`, `status TEXT`, `idempotency_key TEXT`, `error_message TEXT`, `created_at TEXT`, `updated_at TEXT`, `completed_at TEXT` | PK `id`; FK `payment_id → gateway_payments(id)`; UNIQUE `idempotency_key`; CHECK `amount > 0`, `status IN ('pending','succeeded','failed')`; индекс `idx_gateway_refunds_payment` |
| `gateway_webhook_events` | `id INTEGER`, `event_id TEXT`, `payment_id TEXT`, `type TEXT`, `payload TEXT`, `status TEXT`, `attempts INTEGER`, `next_attempt_at TEXT`, `last_status_code INTEGER`, `last_error TEXT`, `created_at TEXT`, `updated_at TEXT`, `delivered_at TEXT` | PK `id`; FK `payment_id → gateway_payments(id)`; CHECK `status IN ('pending','delivered','failed')`; индексы `idx_gateway_webhook_due`, `idx_gateway_webhook_payment`, `idx_gateway_webhook_event_id` |

## 3. ER-диаграмма (магазин)

```mermaid
erDiagram
    users ||--o{ sessions : "имеет"
    users ||--o{ orders : "оформляет"
    users ||--o{ reviews : "пишет"
    users ||--o{ favorites : "добавляет"
    users ||--o{ support_chats : "открывает"
    users ||--o{ carts : "владеет"
    categories ||--o{ products : "содержит"
    products ||--o{ product_variants : "имеет тарифы"
    products ||--o{ reviews : "получает"
    products ||--o{ favorites : "в избранном"
    carts ||--o{ cart_items : "содержит"
    product_variants ||--o{ cart_items : "в корзине"
    orders ||--o{ order_items : "состоит из"
    orders ||--o{ order_history : "история"
    orders ||--o{ payments : "оплачивается"
    orders ||--o{ inventory_reservations : "резервирует"
    orders ||--o{ deliveries : "выдаёт"
    orders ||--o{ refund_requests : "возвраты"
    orders ||--o{ promo_usages : "применяет"
    orders ||--o{ support_chats : "обсуждается"
    order_items ||--o{ deliveries : "единицы"
    product_variants ||--o{ inventory_reservations : "остаток"
    product_variants ||--o{ inventory_keys : "ключи"
    inventory_reservations ||--o{ inventory_keys : "резерв"
    inventory_keys ||--o{ deliveries : "выданный ключ"
    payments ||--o{ refunds : "возврат платежа"
    refund_requests ||--o{ refunds : "порождает"
    promo_codes ||--o{ promo_usages : "используется"
    support_chats ||--o{ support_messages : "сообщения"
    users ||--o{ admin_logs : "действия админа"
```

## 4. ER-диаграмма (ZombiePay)

```mermaid
erDiagram
    gateway_payments ||--o{ gateway_refunds : "возвраты"
    gateway_payments ||--o{ gateway_webhook_events : "webhook-события"
```

## 5. Принципы целостности

- Внешние ключи включены (`PRAGMA foreign_keys = ON`); удаление заказа каскадно удаляет позиции, историю, платежи, резервы, выдачи, заявки и возвраты.
- Уникальные индексы защищают от дублей: `inventory_keys.key_code`, `deliveries.key_code`, `payments.idempotency_key`, `orders.idempotency_key`, `webhook_processed_events.event_id`.
- Частичный уникальный индекс `idx_refund_requests_one_pending` не позволяет создать две активные заявки на возврат одного заказа.
- Состояния статусов ограничены `CHECK`-условиями на уровне БД.
- Резервы и выдачи изменяются в транзакциях с SAVEPOINT; при повторной оплате заказа строка резерва восстанавливается (`released → active`), а не создаётся заново.
