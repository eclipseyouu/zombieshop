# Безопасность

## 1. Аутентификация и сессии

- Сессия хранится на сервере (`sessions`), в cookie `zmb_sid` передаётся только подписанный идентификатор.
- Подпись — HMAC-SHA256 с `SESSION_SECRET`; сравнение — `timingSafeEqual`.
- Cookie: `HttpOnly`, `SameSite=Lax`, `Secure` в production при HTTPS, срок жизни `SESSION_TTL_HOURS`.
- При входе сессия пересоздаётся (защита от session fixation), CSRF-токен меняется.
- Пароли хранятся как `scrypt`-хеши с индивидуальной солью (`N=16384, r=8, p=1`).
- Вход и регистрация ограничены по IP (`createRateLimiter`).

## 2. CSRF

- Токен привязан к сессии и передаётся в `<meta name="csrf-token">`.
- Для POST/PATCH/DELETE требуется `X-CSRF-Token` или `_csrf`.
- GET/HEAD/OPTIONS не проверяются (безопасные методы).
- Webhook монтируется до CSRF, потому что подписывается HMAC, а не сессией.

## 3. CSP и заголовки

`securityHeaders` устанавливает:

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none';
  base-uri 'self'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
X-Frame-Options: DENY
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

Inline-скрипты запрещены: весь JS вынесен в `/js/app.js`, иконки — `/js/lucide.min.js`. Инлайновые `style` разрешены для динамических цветов карточек.

## 4. Проверка webhook

1. Подпись: `HMAC-SHA256(webhookSecret, "<timestamp>.<rawBody>")` сравнивается с `X-ZombiePay-Signature` через `timingSafeEqual`. Неверная, отсутствующая или просроченная подпись → `401` (`invalid_signature`), событие не применяется.
2. Окно времени: `|now - timestamp| <= WEBHOOK_TOLERANCE_SECONDS` (по умолчанию 300 секунд).
3. Дедупликация по `event_id`.
4. Обязательная сверка с провайдером: `getPayment(payment_id)`.
5. Сверяются сумма, валюта и номер заказа. При расхождении — `400` (`status: "rejected"`), статус не меняется.
6. Недоступность провайдера — `502`; ZombiePay повторит доставку. Неизвестный локальный платёж при успешной сверке — `200` (`ignored`).
7. Некорректный payload (например, отсутствует `data.payment.id`) → `400` (`invalid_payload`).

Даже при валидной подписи событие не применяется, если данные платежа не совпадают с заказом. Это защищает от повторного использования подписи для другого заказа.

## 5. Авторизация

- `/admin/*` — только роль `admin`; `/account/*` — только владелец.
- Доступ к заказу: администратор, владелец (`order.user_id`) или обладатель публичной ссылки гостевого заказа.
- Гостевые заказы привязываются к аккаунту после входа (`claimGuestOrders`).
- Заблокированный пользователь не проходит аутентификацию.

## 6. Валидация и данные

- Все входные строки проходят `sanitizeText` (удаление `\u0000`, обрезка длины).
- Email проверяется регулярным выражением, пароль — требованиями к длине и составу.
- Цены и количества — целые числа; отрицательные значения отклоняются.
- SQL-запросы параметризованы; динамический SQL ограничен доверенными фрагментами.
- EJS экранирует вывод по умолчанию; `contentHtml` документации формируется из локальных `.md` через `marked`.

## 7. Секреты

- `.env` в `.gitignore`; в репозитории только `.env.example`.
- `SESSION_SECRET`, `ZOMBIEPAY_API_SECRET`, `ZOMBIEPAY_WEBHOOK_SECRET` генерируются `npm run setup`.
- Секреты не логируются; `maskSecret` используется для отображения.

## 8. Ограничения и устойчивость

- Лимиты размера тела: 300 КБ магазин, 100 КБ шлюз.
- Таймауты запросов к провайдеру (`PAYMENT_TIMEOUT_MS`).
- Идемпотентность платежей, возвратов и заказов.
- Транзакции с SAVEPOINT для согласованности резервов и выдачи.
- Ошибки 5xx не раскрывают стек пользователю, но логируются.

## 9. Чек-лист перед публикацией

- [ ] Заполнены все секреты, `NODE_ENV=production`.
- [ ] Включён HTTPS, cookie `Secure`.
- [ ] `INDEXING_ENABLED=true` только для публичного домена.
- [ ] Настроены резервные копии (`npm run backup`).
- [ ] Проверены сценарии webhook и возвратов.
- [ ] Ограничен доступ к `/admin` на уровне инфраструктуры (по возможности).
