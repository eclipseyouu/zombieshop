# Установка и запуск на новом компьютере

## 1. Требования

- Операционная система: Windows 10/11, Linux или macOS.
- Node.js **24.0.0 или новее** (используется встроенный модуль `node:sqlite`; на Node 20/22 проект не запустится).
- npm 11+ (поставляется вместе с Node.js).
- Свободные локальные порты `3000` (ZombieShop) и `4000` (ZombiePay).
- Для браузерного теста `npm run test:e2e`: установленный Microsoft Edge или Google Chrome.
- Дополнительные СУБД, Docker и облачные сервисы не требуются.

Проверить версии:

```bash
node -v    # v24.x.x
npm -v     # 11.x.x
```

## 2. Установка

1. Получите файлы проекта (клонирование репозитория или распаковка архива) и откройте терминал в корневой папке `zombieshop`.
2. Установите зависимости строго по `package-lock.json`:

```bash
npm ci
```

## 3. Первоначальная настройка

```bash
npm run setup
```

Скрипт:

- создаёт `.env` (если файла ещё нет) со случайными `SESSION_SECRET`, `ZOMBIEPAY_API_SECRET`, `ZOMBIEPAY_WEBHOOK_SECRET`;
- создаёт каталоги `data/`, `data/backups/`, `logs/`;
- применяет миграции к `data/zombieshop.db`;
- заполняет базу демо-каталогом: 5 категорий, 19 товаров, 74 тарифа, промокоды `BRAINS10`, `ZOMBIE500`, `SLIME15`, хиты и новинки;
- повторный запуск безопасен: существующие данные не перезаписываются.

Создайте администратора:

```bash
npm run create-admin -- --email admin@example.com --password "НадёжныйПароль123" --name "Администратор"
```

Без аргументов скрипт запросит данные интерактивно. Пароль должен содержать не менее 8 символов, буквы и цифры.

## 4. Запуск

```bash
npm start
```

Один процесс запускает оба приложения:

| Сервис | Адрес |
| --- | --- |
| Главная ZombieShop | http://localhost:3000 |
| Каталог | http://localhost:3000/catalog |
| Корзина | http://localhost:3000/cart |
| Личный кабинет | http://localhost:3000/account |
| Админ-панель | http://localhost:3000/admin |
| Документация | http://localhost:3000/docs |
| ZombiePay | http://localhost:4000 |
| Проверка магазина | http://localhost:3000/health |
| Проверка шлюза | http://localhost:4000/health |

Остановка — `Ctrl+C` в терминале. Логи пишутся в `logs/shop.out.log`, `logs/shop.err.log`, `logs/gw.out.log`, `logs/gw.err.log`.

## 5. Режим разработки

```bash
npm run dev
```

Запускает процесс с `--watch` по каталогам `src` и `zombiepay`. При изменении серверных файлов процессы перезапускаются.

## 6. Проверка установки

```bash
npm test            # 68 автоматических тестов
npm run test:e2e    # браузерный сценарий, 30 проверок и 16 скриншотов
```

Если браузер установлен в нестандартное место, задайте путь:

```powershell
$env:E2E_BROWSER_PATH = "D:\Browsers\msedge.exe"
npm run test:e2e
```

## 7. Возможные проблемы

| Симптом | Решение |
| --- | --- |
| `Cannot find module 'node:sqlite'` | Обновите Node.js до 24+ |
| `EADDRINUSE` на 3000/4000 | Остановите другой процесс или измените `PORT`/`ZOMBIEPAY_PORT` в `.env` |
| `SESSION_SECRET не задан` в production | Выполните `npm run setup` или задайте секреты вручную |
| Страница без стилей | Проверьте, что запущен именно `npm start` и доступны `/css`, `/fonts`, `/js` |
| Шлюз отвечает 503 | Проверьте `ZOMBIEPAY_API_SECRET` в `.env` и что процесс ZombiePay запущен |
| Не находится Edge/Chrome для e2e | Установите браузер или задайте `E2E_BROWSER_PATH` |
| Нужно сбросить демо-данные | Остановите приложение, удалите `data/zombieshop.db*` и `data/zombiepay.db*`, выполните `npm run setup` |

## 8. Резервная копия

```bash
npm run backup
```

Копии баз создаются через `VACUUM INTO` в `data/backups/` с меткой времени.
