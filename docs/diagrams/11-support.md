# 11. Схема взаимодействия пользователя с поддержкой

```mermaid
sequenceDiagram
  actor U as Покупатель / гость
  actor A as Администратор
  participant S as ZombieShop
  participant DB as БД магазина

  U->>S: POST /support/chats (тема, первое сообщение)
  S->>DB: support_chats (open), support_messages (customer)
  S-->>U: страница чата
  U->>S: POST /support/chats/:id/messages
  S->>DB: support_messages (customer)
  A->>S: GET /admin/support
  S->>DB: список открытых чатов
  A->>S: POST /admin/support/:id/reply
  S->>DB: support_messages (operator), last_message_at
  A->>S: POST /admin/support/:id/close (при необходимости)
  S->>DB: support_chats status = closed, closed_at
  U->>S: GET /support/:id
  S->>DB: сообщения пользователя и оператора
  S-->>U: HTML-экранированный диалог
```
