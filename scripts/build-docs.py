# -*- coding: utf-8 -*-
"""Сборка пояснительной записки (DOCX) и презентации (PPTX) проекта ZombieShop."""
from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

from pptx import Presentation
from pptx.dml.color import RGBColor as PptxRGB
from pptx.enum.text import PP_ALIGN
from pptx.util import Emu, Inches as PInches, Pt as PPt

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
SHOTS = DOCS / "screenshots"
DOCX_OUT = DOCS / "ZombieShop_Пояснительная_записка.docx"
PPTX_OUT = DOCS / "ZombieShop_Презентация.pptx"

GREEN = RGBColor(0x2E, 0x6B, 0x1E)
DARK = RGBColor(0x1A, 0x1A, 0x1A)
GREY = RGBColor(0x55, 0x55, 0x55)
PPT_BG = PptxRGB(0x0A, 0x0D, 0x09)
PPT_SURFACE = PptxRGB(0x15, 0x1C, 0x12)
PPT_ACID = PptxRGB(0x9B, 0xFF, 0x3D)
PPT_TEXT = PptxRGB(0xEE, 0xF4, 0xE6)
PPT_MUTED = PptxRGB(0x9A, 0xA9, 0x95)


# ----------------------------------------------------------------------------
# DOCX helpers
# ----------------------------------------------------------------------------

def shade(cell, hex_color):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_color)
    tc_pr.append(shd)


def add_heading(doc, text, level=1):
    h = doc.add_heading(text, level=level)
    for run in h.runs:
        run.font.color.rgb = GREEN if level <= 2 else DARK
        run.font.name = "Calibri"
    return h


def add_para(doc, text, bold=False, italic=False, size=11, color=None, align=None, space_after=6):
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.bold = bold
    run.italic = italic
    run.font.size = Pt(size)
    if color is not None:
        run.font.color.rgb = color
    if align is not None:
        p.alignment = align
    p.paragraph_format.space_after = Pt(space_after)
    p.paragraph_format.line_spacing = 1.15
    return p


def add_bullets(doc, items, style="List Bullet"):
    for item in items:
        p = doc.add_paragraph(item, style=style)
        p.paragraph_format.space_after = Pt(2)


def add_numbered(doc, items):
    for item in items:
        p = doc.add_paragraph(item, style="List Number")
        p.paragraph_format.space_after = Pt(2)


def add_table(doc, headers, rows, widths=None, font_size=9.5):
    table = doc.add_table(rows=1, cols=len(headers))
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    hdr = table.rows[0].cells
    for i, text in enumerate(headers):
        hdr[i].text = ""
        p = hdr[i].paragraphs[0]
        run = p.add_run(text)
        run.bold = True
        run.font.size = Pt(font_size)
        run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
        shade(hdr[i], "2E6B1E")
    for r_index, row in enumerate(rows):
        cells = table.add_row().cells
        for i, value in enumerate(row):
            cells[i].text = ""
            p = cells[i].paragraphs[0]
            run = p.add_run(str(value))
            run.font.size = Pt(font_size)
            p.paragraph_format.space_after = Pt(1)
        if r_index % 2 == 1:
            for cell in cells:
                shade(cell, "EEF4E8")
    if widths:
        for row in table.rows:
            for i, width in enumerate(widths):
                row.cells[i].width = Cm(width)
    doc.add_paragraph().paragraph_format.space_after = Pt(4)
    return table


def add_caption(doc, text):
    add_para(doc, text, italic=True, size=9.5, color=GREY, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=10)


def add_picture(doc, name, caption=None, width_cm=16.2):
    path = SHOTS / name
    if not path.exists():
        return
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.add_run().add_picture(str(path), width=Cm(width_cm))
    if caption:
        add_caption(doc, caption)


def page_break(doc):
    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)


def build_docx():
    doc = Document()
    section = doc.sections[0]
    section.left_margin = Cm(2.5)
    section.right_margin = Cm(1.5)
    section.top_margin = Cm(2.0)
    section.bottom_margin = Cm(2.0)

    normal = doc.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), "Calibri")

    # ---- Title page ----
    for _ in range(4):
        doc.add_paragraph()
    add_para(doc, "КУРСОВАЯ РАБОТА", bold=True, size=16, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=18)
    add_para(doc, "по дисциплине «Разработка веб-приложений»", size=12, color=GREY, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=30)
    add_para(doc, "Тема 3. Разработка веб-приложения интернет-магазина с интегрированным платёжным модулем", bold=True, size=14, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=12)
    add_para(doc, "ZombieShop — магазин цифровых подписок", bold=True, size=18, color=GREEN, align=WD_ALIGN_PARAGRAPH.CENTER, space_after=48)
    add_para(doc, "Выполнил: ______________________________", size=11, align=WD_ALIGN_PARAGRAPH.RIGHT, space_after=4)
    add_para(doc, "Группа: ______________________________", size=11, align=WD_ALIGN_PARAGRAPH.RIGHT, space_after=4)
    add_para(doc, "Проверил: ______________________________", size=11, align=WD_ALIGN_PARAGRAPH.RIGHT, space_after=60)
    add_para(doc, "2026", size=12, align=WD_ALIGN_PARAGRAPH.CENTER)
    page_break(doc)

    # ---- Аннотация и содержание ----
    add_heading(doc, "Аннотация", 1)
    add_para(doc, "В работе спроектировано и реализовано веб-приложение интернет-магазина цифровых подписок ZombieShop с интегрированным платёжным модулем. Приложение построено на Node.js, Express 4, шаблонах EJS и встроенной СУБД SQLite; платёжная часть включает собственный тестовый шлюз ZombiePay Emulator и готовый адаптер под API ЮKassa. Реализованы каталог, корзина, промокоды, личный кабинет, избранное, отзывы, чат поддержки, административная панель, сквозной сценарий оплаты с выдачей цифровых ключей, возвраты и механизмы идемпотентности и сверки статусов. Работоспособность подтверждена 41 автоматическим тестом.")
    add_para(doc, "Ключевые слова: интернет-магазин, цифровые товары, платёжный модуль, вебхуки, HMAC, идемпотентность, Node.js, Express, SQLite, ЮKassa.")

    add_heading(doc, "Содержание", 1)
    for line in [
        "Введение",
        "1. Анализ предметной области и постановка задачи",
        "2. Архитектура и стек технологий",
        "3. Дизайн-система и интерфейс",
        "4. Платёжный модуль",
        "5. Тестирование",
        "6. Отладка и найденные проблемы",
        "Заключение",
        "Список использованных источников",
    ]:
        p = doc.add_paragraph(line)
        p.paragraph_format.space_after = Pt(3)
    page_break(doc)

    # ---- Введение ----
    add_heading(doc, "Введение", 1)
    add_para(doc, "Рынок цифровых подписок растёт: пользователи регулярно оплачивают доступ к нейросетям, музыкальным и видеосервисам, игровым платформам и инструментам для работы. Для продавца ключевым становится не только каталог и удобное оформление заказа, но и надёжная интеграция с платёжным шлюзом: подтверждение оплаты должно происходить автоматически, без потери заказов при сбоях сети и без повторной выдачи товара.")
    add_para(doc, "Актуальность работы обусловлена необходимостью понять и реализовать полный цикл электронной коммерции: от витрины и корзины до обработки асинхронных уведомлений платёжного провайдера, сверки статусов, возвратов и защиты от подделки и повторов событий.")
    add_para(doc, "Цель работы — разработать веб-приложение интернет-магазина цифровых подписок с интегрированным платёжным модулем, поддерживающим тестовый шлюз и адаптер реального провайдера.")
    add_para(doc, "Задачи:", bold=True, space_after=2)
    add_numbered(doc, [
        "Проанализировать предметную область и сформулировать функциональные и нефункциональные требования.",
        "Спроектировать архитектуру приложения и модель данных, выбрать стек технологий.",
        "Реализовать витрину: каталог, поиск, фильтры, карточку товара, корзину, промокоды, оформление заказа, личный кабинет, избранное, отзывы, чат поддержки.",
        "Разработать платёжный модуль: адаптеры провайдеров, эмулятор шлюза, создание платежей, обработку вебхуков с проверкой подписи, идемпотентность, сверку статусов, возвраты и выдачу цифровых ключей.",
        "Реализовать административную панель: заказы, возвраты, промокоды, чаты, журнал вебхуков.",
        "Создать авторскую дизайн-систему и адаптивный интерфейс, обеспечить доступность и SEO.",
        "Покрыть ключевые сценарии автоматическими тестами и оформить протокол тестирования.",
        "Подготовить документацию проекта и презентацию.",
    ])
    add_para(doc, "Объект исследования — процессы электронной коммерции при продаже цифровых товаров. Предмет — методы и средства интеграции веб-приложения с платёжным шлюзом.")
    add_para(doc, "Практическая значимость: полученное приложение можно использовать как учебный стенд для демонстрации полного платёжного сценария, а адаптер ЮKassa и структура платёжного сервиса пригодны для перехода на реальные платежи сменой переменных окружения.")
    page_break(doc)

    # ---- 1 ----
    add_heading(doc, "1. Анализ предметной области и постановка задачи", 1)
    add_heading(doc, "1.1. Продукт и пользователи", 2)
    add_para(doc, "ZombieShop — авторский магазин цифровых подписок с лёгкой «зомби»-тематикой: ИИ-сервисы (ChatGPT Plus, Claude Pro, Gemini, Midjourney и др.), музыка и видео, игры и Steam, творчество и работа, разное (Telegram Premium, подарочные сертификаты). В каталоге 20 товаров, у каждого — варианты тарифов с разным сроком действия, остатки и история продаж.")
    add_para(doc, "Роли пользователей:")
    add_bullets(doc, [
        "Гость — просматривает каталог и карточки товаров, собирает корзину, оформляет заказ с указанием e-mail и оплачивает его, получает доступ к заказу по секретной ссылке.",
        "Зарегистрированный покупатель — дополнительно видит историю заказов и коды активации в личном кабинете, добавляет товары в избранное, оставляет отзывы (только по купленным товарам), оформляет заявку на возврат, общается с поддержкой.",
        "Администратор (оператор) — управляет заказами, синхронизирует статусы со шлюзом, одобряет или отклоняет возвраты, оформляет возвраты напрямую, ведёт промокоды, отвечает в чате, просматривает журнал вебхуков.",
    ])
    add_heading(doc, "1.2. Функциональные требования", 2)
    add_bullets(doc, [
        "Каталог с поиском по названию и описанию, фильтром по категории, сортировкой (популярность, цена по возрастанию/убыванию, рейтинг, новинки) и пагинацией.",
        "Карточка товара: варианты тарифов, остаток, состав, инструкция, отзывы, похожие товары, микроразметка Product.",
        "Корзина: добавление, изменение количества, удаление, промокоды трёх типов (процентный, фиксированный, с порогом и лимитом использований).",
        "Оформление заказа гостем и пользователем, проверка e-mail, фиксация цен и скидки в заказе.",
        "Онлайн-оплата: создание платежа, переход на платёжную страницу шлюза, возврат на сайт, автоматическое подтверждение оплаты, выдача цифровых ключей ZMB-XXXX-XXXX-XXXX, повторная оплата после отказа.",
        "Возвраты: заявка покупателя, решение оператора, прямой возврат администратором, корректное изменение статусов заказа, платежа и возврата.",
        "Личный кабинет: регистрация, вход, заказы, коды, отзывы, заявки на возврат.",
        "Избранное и отзывы, чат поддержки с быстрыми FAQ-вопросами и ответами оператора.",
        "Административная панель с обзором показателей и журналом вебхуков.",
        "Документация проекта на сайте, SEO-файлы robots.txt и sitemap.xml, страница 404.",
    ])
    add_heading(doc, "1.3. Нефункциональные требования", 2)
    add_bullets(doc, [
        "Надёжность платежей: подтверждение только по авторитетным данным шлюза (подписанный вебхук или сверка по API), идемпотентность, атомарность выдачи ключей и списания остатков.",
        "Безопасность: хеширование паролей scrypt, CSRF-защита форм, HMAC-подписи вебхуков с окном времени, проверка суммы и валюты, разграничение доступа к заказам и админке.",
        "Удобство: адаптивная вёрстка, доступность с клавиатуры, поддержка prefers-reduced-motion, понятные сообщения об ошибках.",
        "Сопровождаемость: модульная структура, конфигурация через переменные окружения, автоматические тесты и протокол.",
    ])
    page_break(doc)

    # ---- 2 ----
    add_heading(doc, "2. Архитектура и стек технологий", 1)
    add_heading(doc, "2.1. Стек", 2)
    add_table(doc, ["Слой", "Технологии"], [
        ["Runtime", "Node.js 24 (ESM), встроенный модуль node:sqlite"],
        ["Веб-сервер", "Express 4, express-session с хранилищем сессий в SQLite"],
        ["Шаблоны", "EJS, серверный рендеринг, partials"],
        ["Платёжный шлюз", "Собственный эмулятор ZombiePay (Express) + адаптер ЮKassa API v3"],
        ["Фронтенд", "Vanilla JS, CSS без сборщика, локальные шрифты Russo One / Rubik / JetBrains Mono"],
        ["Тестирование", "node:test, node:assert, собственные HTTP-хелперы"],
        ["Документация", "Markdown (рендеринг marked), DOCX и PPTX (python-docx, python-pptx)"],
    ], widths=[4.0, 12.2])
    add_para(doc, "Выбор стека обусловлен требованиями учебного проекта: минимум внешних зависимостей, воспроизводимый запуск одной командой, доступность всех механизмов для изучения и отсутствие необходимости в сборке фронтенда. Встроенный в Node.js модуль node:sqlite позволяет обойтись без нативной компиляции драйверов СУБД.")

    add_heading(doc, "2.2. Структура проекта", 2)
    add_table(doc, ["Каталог / файл", "Назначение"], [
        ["src/server.js, src/app.js", "Точка входа магазина, сборка Express-приложения, middleware, CSRF, вебхук, SEO-файлы"],
        ["src/runtime.js, src/db.js", "Конфигурация из переменных окружения, выбор адаптера, открытие БД, транзакции, схема"],
        ["src/seed.js, src/seed-data.js", "Идемпотентный демо-сид: 20 товаров, тарифы, отзывы, промокоды, пользователи, заказы"],
        ["src/payments/", "Подпись вебхуков, ошибки, работа с копейками, адаптеры emulator и yookassa"],
        ["src/services/payments.js", "PaymentService: оплата, вебхуки, сверка, возвраты, блокировки"],
        ["src/store/", "Модули доступа к данным: users, products, cart, promo, orders, reviews, favorites, returns, chat"],
        ["src/routes/", "Маршруты: shop, auth, checkout, account, admin, chat, docs"],
        ["gateway/", "Эмулятор шлюза ZombiePay: API, платёжная страница, тестовые сценарии, доставка вебхуков"],
        ["views/, public/", "EJS-шаблоны, стили, клиентские скрипты, изображения, шрифты"],
        ["test/", "41 автоматический тест и HTTP-хелперы"],
        ["scripts/, docs/", "Генераторы обложек и протокола, сборка документов, документация и скриншоты"],
    ], widths=[5.0, 11.2])

    add_heading(doc, "2.3. Модель данных", 2)
    add_para(doc, "Реляционная модель SQLite включает таблицы: users, sessions, categories, products, product_variants, orders, order_items, order_item_keys, payments, refunds, return_requests, promo_codes, promo_usages, reviews, favorites, chat_threads, chat_messages, webhook_events. Денежные суммы хранятся целыми числами в копейках; ключи идемпотентности и внешние идентификаторы шлюза индексируются; webhook_events имеет уникальный индекс по (provider, event_id), что на уровне БД гарантирует однократную обработку события.")
    add_para(doc, "Ключевые связи: заказ содержит позиции (снимок названия, варианта и цены на момент покупки), позиции получают ключи после оплаты; к заказу привязаны попытки оплаты payments и возвраты refunds; заявка на возврат ссылается на заказ, пользователя и созданный возврат.")

    add_heading(doc, "2.4. Маршрутизация и рендеринг", 2)
    add_para(doc, "Страницы формируются на сервере шаблонами EJS, что упрощает SEO и работу без JavaScript. Клиентские скрипты прогрессивно улучшают интерфейс: мобильное меню, анимации появления, изменение количества в корзине без перезагрузки, копирование ключей, избранное через JSON-API, виджет чата и опрос статуса оплаты на странице возврата с оплаты. Для API и AJAX-запросов CSRF-токен передаётся заголовком X-CSRF-Token; вебхук шлюза аутентифицируется подписью и исключён из CSRF-проверки.")
    page_break(doc)

    # ---- 3 ----
    add_heading(doc, "3. Дизайн-система и интерфейс", 1)
    add_para(doc, "Интерфейс выполнен в авторской тёмной «токсичной» теме: кислотно-зелёный акцент на почти чёрном фоне, крупные рубленые заголовки Russo One, текст Rubik, технические элементы JetBrains Mono, скруглённые карточки с плотной обводкой, наклонные стикеры и маскот-логотип. Дизайн-токены вынесены в CSS-переменные, что обеспечивает единообразие всех страниц.")
    add_table(doc, ["Токен", "Значение", "Применение"], [
        ["--bg / --surface", "#0a0d09 / #151c12", "Фон страницы и карточек"],
        ["--border / --border-strong", "#2a3a22 / #3d5230", "Границы и активные состояния"],
        ["--text / --muted", "#eef4e6 / #9aa895", "Основной и вторичный текст"],
        ["--acid / --acid-strong", "#9bff3d / #7ae01f", "Главное действие, акценты, успех"],
        ["--orange / --red / --yellow", "#ff8a3d / #ff5a5a / #ffd23f", "Скидки и предупреждения, ошибки, рейтинг и бейдж «Хит продаж»"],
        ["--radius / --ease", "22px / cubic-bezier(.22,1,.36,1)", "Скругления и плавность анимаций"],
    ], widths=[4.2, 4.6, 7.4], font_size=9)
    add_para(doc, "Обложки товаров генерируются скриптом scripts/generate-covers.mjs в SVG 800×480: градиент по акценту категории, сетка, инициалы, заголовок, чип категории, бейдж и бренд-строка. Такой подход даёт единый визуальный стиль каталога без растровых изображений и позволяет перегенерировать ассеты при изменении каталога.")
    add_picture(doc, "home.png", "Рисунок 1 — Главная страница: hero-блок с маскотом, стикеры преимуществ, категории")
    add_picture(doc, "catalog.png", "Рисунок 2 — Каталог: поиск, категории, сортировка, карточки с обложками и бейджами")
    page_break(doc)
    add_picture(doc, "product.png", "Рисунок 3 — Карточка товара: тарифы, цена, описание и отзывы")
    add_picture(doc, "cart.png", "Рисунок 4 — Корзина (пустое состояние с маскотом)")
    add_picture(doc, "docs.png", "Рисунок 5 — Раздел документации на сайте")
    add_para(doc, "Доступность и адаптивность: семантические ориентиры и ссылка «Перейти к содержимому», видимый фокус, подписи к полям и текстовые описания ошибок, aria-атрибуты для интерактивных элементов, поддержка prefers-reduced-motion, брейкпоинты 1024/760/480 px, мобильное меню и горизонтальные ленты. Изображения имеют размеры и ленивую загрузку.")
    page_break(doc)

    # ---- 4 ----
    add_heading(doc, "4. Платёжный модуль", 1)
    add_heading(doc, "4.1. Компоненты и принципы", 2)
    add_para(doc, "Платёжный модуль отделён от витрины сервисом PaymentService (src/services/payments.js) и адаптерами провайдеров (src/payments/adapters/). Витрина создаёт заказ и вызывает startPayment, а всё остальное — создание платежа в шлюзе, обработку вебхуков, сверку и возвраты — выполняет сервис. Провайдер выбирается переменной PAYMENT_PROVIDER: emulator (тестовый шлюз ZombiePay) или yookassa.")
    add_para(doc, "Внутри системы суммы хранятся в копейках; на границе со шлюзом передаются строки вида \"2190.00\" и валюта RUB. Сумма платежа всегда берётся из заказа, а не из данных формы.")
    add_heading(doc, "4.2. Последовательность оплаты", 2)
    add_numbered(doc, [
        "Покупатель нажимает «Оплатить» на странице заказа: POST /order/:publicId/pay вызывает PaymentService.startPayment.",
        "Сервис под блокировкой заказа проверяет статус, переиспользует ожидающий платёж либо создаёт новый через adapter.createPayment с Idempotence-Key вида zshop-<номер заказа>-<попытка>.",
        "Шлюз возвращает confirmation_url; магазин сохраняет платёж в таблице payments и перенаправляет покупателя на платёжную страницу шлюза.",
        "Покупатель вводит тестовую карту; шлюз переводит платёж в succeeded или canceled и отправляет подписанный вебхук payment.succeeded / payment.canceled.",
        "Магазин проверяет подпись и метку времени, идемпотентно применяет событие в транзакции: платёж становится succeeded, заказ — paid, остатки уменьшаются, счётчик продаж растёт, выдаются уникальные ключи ZMB-XXXX-XXXX-XXXX.",
        "Шлюз перенаправляет покупателя на /pay/return; страница и клиентский скрипт опрашивают /api/orders/:publicId/status, который дополнительно сверяет статус со шлюзом и показывает ключи.",
    ])
    add_heading(doc, "4.3. Вебхуки и их защита", 2)
    add_para(doc, "Вебхук приходит методом POST на /api/payments/webhook. Заголовки: X-Event-Id, X-Timestamp, X-Signature. Подпись — hex(HMAC_SHA256(secret, timestamp + \".\" + rawBody)) и вычисляется по сырому телу запроса. Проверяется допустимое окно метки времени ±300 секунд, совпадение X-Event-Id с event_id из тела, корректность JSON и структуры события; сравнение подписи выполняется за постоянное время. Неверные запросы получают 401, а факт отклонения фиксируется в журнале webhook_events (signature_valid = 0, причина в поле result).")
    add_table(doc, ["Ситуация", "HTTP", "Результат"], [
        ["Подпись, структура и время корректны, событие применено", "200", "paid / canceled / refunded / processed"],
        ["Событие с тем же event_id уже обрабатывалось", "200", "duplicate (изменений нет)"],
        ["Сумма или валюта не совпадает с платежом заказа", "200", "amount_mismatch, status rejected — заказ не оплачен"],
        ["Недопустимый переход (успех после отмены или наоборот)", "200", "state_conflict, status ignored"],
        ["Неизвестный платёж, возврат или тип события", "200", "ignored"],
        ["Нет подписи, неверная подпись, просроченная метка, несовпадение event_id, некорректный JSON", "401", "rejected + запись в журнал"],
    ], widths=[7.4, 1.4, 7.4], font_size=9)

    add_heading(doc, "4.4. Идемпотентность, конкурентность и сверка", 2)
    add_bullets(doc, [
        "Идемпотентность вебхуков: уникальный индекс (provider, event_id) и проверка существования события внутри транзакции.",
        "Идемпотентность платежей и возвратов: детерминированные ключи Idempotence-Key; повтор с теми же параметрами возвращает тот же объект, с другими — конфликт 409.",
        "Блокировка withLock('order:<id>') сериализует создание платежа, сверку и возвраты по одному заказу; транзакции гарантируют атомарность изменения статусов, остатков и выдачи ключей.",
        "Защита от двойной выдачи: fulfillOrder проверяет статус заказа и уже выданное количество ключей по каждой позиции.",
        "Сверка (reconciliation): syncOrder опрашивает шлюз по незавершённым платежам и возвратам и применяет результат той же логикой, что и вебхук. Запускается на странице /pay/return, при опросе API статуса, кнопкой на странице заказа и в админке.",
    ])
    add_table(doc, ["Тестовая карта", "Сценарий", "Ожидаемое поведение"], [
        ["4242 4242 4242 4242", "Успешная оплата", "Вебхук payment.succeeded, заказ paid, ключи выданы"],
        ["4000 0000 0000 0002", "Недостаточно средств", "Платёж canceled, заказ payment_failed, доступна повторная оплата"],
        ["4000 0000 0000 0069", "Просроченная карта", "Платёж canceled (expired_card)"],
        ["4000 0000 0000 0119", "Сбой шлюза, вебхук не отправляется", "Статус подтягивается сверкой по API, заказ payment_failed"],
        ["4000 0000 0000 0127", "Успех, вебхук с задержкой", "Сверка подтверждает оплату раньше вебхука; поздний вебхук даёт already_succeeded без дублей"],
        ["4000 0000 0000 0101", "Успех, дубль вебхука", "Второе событие с тем же event_id — duplicate, ключи и остатки не дублируются"],
    ], widths=[3.6, 4.4, 8.2], font_size=9)

    add_heading(doc, "4.5. Статусы заказа и возвраты", 2)
    add_table(doc, ["Статус", "Смысл и переходы"], [
        ["awaiting_payment", "Заказ создан; после успешной оплаты → paid, после отказа или отмены → payment_failed"],
        ["paid", "Оплачен, ключи выданы; заявка на возврат → refund_pending; прямой возврат администратора → refunded"],
        ["payment_failed", "Оплата не прошла; повторная оплата → awaiting_payment → paid"],
        ["refund_pending", "Заявка на возврат на рассмотрении; одобрение → refunded (после успеха возврата), отклонение → paid"],
        ["refunded", "Возврат выполнен на полную сумму; повторная оплата запрещена"],
    ], widths=[3.6, 12.6], font_size=9)
    add_para(doc, "Возврат оформляется заявкой покупателя (только владелец оплаченного заказа; повторная заявка отклоняется) либо администратором напрямую. Сумма возврата равна невозвращённому остатку заказа; ключ идемпотентности привязан к заявке (return-<id>) или к заказу, поэтому повторное одобрение не создаёт второй возврат. Возврат выполняется через шлюз (эмулятор подтверждает его сразу и присылает refund.succeeded), после чего заказ переходит в refunded.")

    add_heading(doc, "4.6. Адаптеры и переход на ЮKassa", 2)
    add_para(doc, "Адаптер реализует единый интерфейс: createPayment, getPayment, createRefund, getRefund, verifyWebhook и имя провайдера. Адаптер эмулятора обращается к ZombiePay по X-Api-Key и Idempotence-Key и проверяет HMAC-подпись вебхуков. Адаптер ЮKassa использует HTTP Basic (shopId:secretKey) и API v3. Поскольку ЮKassa не подписывает уведомления, адаптер не доверяет телу вебхука: он перезапрашивает объект платежа или возврата через API и строит событие по авторитетному ответу, поэтому подделанное уведомление не может оплатить заказ.")
    add_para(doc, "Для перехода на реальные платежи достаточно задать PAYMENT_PROVIDER=yookassa, YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY и указать URL уведомлений в личном кабинете провайдера. Ошибки сети и API классифицируются адаптерами как повторяемые и неповторяемые (PaymentGatewayError с полями code, retryable, httpStatus).")
    page_break(doc)

    # ---- 5 ----
    add_heading(doc, "5. Тестирование", 1)
    add_para(doc, "Для проверки работоспособности написано 41 автоматическое тестирование на встроенном раннере node:test. Каждый тест поднимает приложение и эмулятор шлюза на свободных портах с новой временной базой данных SQLite, сокращёнными таймерами доставки вебхуков и удаляет всё после завершения, поэтому тесты изолированы и не требуют запущенных сервисов. Полный прогон выполняется командой npm test, протокол формируется командой npm run protocol.")
    add_table(doc, ["Набор", "Кол-во", "Что проверяет"], [
        ["test/adapters.test.js", "8", "Контракт адаптеров эмулятора и ЮKassa через stub-сервер: заголовки, идемпотентность, ошибки, подпись вебхуков и перезапрос статуса по API"],
        ["test/payment-flow.test.js", "9", "Сквозные сценарии оплаты через HTTP: успех, количество ключей, отказ и повтор, отмена, потерянный/задержанный/дублирующийся вебхук, переиспользование платежа, страница /pay/return"],
        ["test/webhooks-security.test.js", "11", "Отсутствие и неверность подписи, подделка тела, окно времени, event_id mismatch, неизвестный платёж, несовпадение суммы и валюты, идемпотентность, конфликты состояний, CSRF, доступ к статусу заказа"],
        ["test/refunds.test.js", "6", "Заявка покупателя, одобрение и отклонение, повторная заявка, чужой пользователь, прямой возврат администратором, защита действий админки"],
        ["test/site.test.js", "7", "Страницы и SEO-файлы, каталог (фильтры, поиск, сортировка, пагинация), корзина и промокоды, избранное, отзывы только от покупателей, чат поддержки, регистрация и вход"],
    ], widths=[4.6, 1.6, 10.0], font_size=9)
    add_para(doc, "По результатам последнего прогона все 41 тест пройдены успешно, суммарное время — около 10 секунд. Автоматически сформированный протокол с условиями проведения, сводкой по наборам и детализацией по каждому тесту находится в файле docs/testing/protocol.md и дублируется в разделе «Документация» на сайте.")
    add_para(doc, "Ручное тестирование дополняет автоматическое: проверены отображение страниц в браузере Edge (скриншоты в docs/screenshots), адаптивная вёрстка, работа виджета чата, копирование ключей, сценарий оплаты на тестовой странице шлюза, админка и страница возврата с оплаты.")
    page_break(doc)

    # ---- 6 ----
    add_heading(doc, "6. Отладка и найденные проблемы", 1)
    add_para(doc, "В ходе разработки и проверки зафиксирован ряд реальных проблем; каждая описана в docs/debug-report.md с симптомом, причиной и подтверждением исправления. Основные из них приведены в таблице.")
    add_table(doc, ["Проблема", "Причина", "Исправление"], [
        ["Обложки товаров не отображались", "В сид-данных путь к обложке не содержал подкаталог covers/, БД хранила старые пути", "Исправлен путь в seed-data.js, добавлен генератор SVG-обложек, база пересоздана"],
        ["Бейджи выводились как hit/new/sale", "В шаблонах использовалось сырое поле badge без словаря", "Добавлен BADGE_LABELS в format.js и res.locals, обновлены шаблоны карточки и товара; процесс перезапущен"],
        ["Стикер на главной перекрывал подпись", "Абсолютное позиционирование поверх текста карточки", "Стикер .sticker-2 вынесен ниже правого края карточки (bottom: -34px; right: -18px)"],
        ["Бренд-строка на обложках спорила с бейджами", "Неудачная композиция SVG", "Бренд-группа перенесена в правый нижний угол, обложки перегенерированы"],
        ["Демо-доступ не подходил", "В шаблонах был указан несуществующий пользователь", "Тексты приведены к demo@zombieshop.ru / zombie123"],
        ["npm test падал с MODULE_NOT_FOUND", "В Node.js 24 каталог в --test не обходится рекурсивно", "Скрипт переведён на глоб \"test/*.test.js\""],
        ["Плавающий сбой теста оплаты", "Гонка: проверка журнала вебхуков до его записи при сверке раньше вебхука", "Ожидание записи события и допустимые результаты paid/already_succeeded"],
        ["Набор adapters.test.js шёл 71 с", "Таймер отложенного вебхука 60 с удерживал процесс", "В тестовом стенде заданы быстрые таймеры — около 0,6 с"],
    ], widths=[4.6, 5.4, 6.2], font_size=8.8)
    page_break(doc)

    # ---- Заключение ----
    add_heading(doc, "Заключение", 1)
    add_para(doc, "В результате курсовой работы разработано полнофункциональное веб-приложение интернет-магазина цифровых подписок ZombieShop с интегрированным платёжным модулем. Реализованы витрина с каталогом, поиском, фильтрами, карточкой товара, корзиной и промокодами; оформление заказа гостем и пользователем; личный кабинет, избранное, отзывы и чат поддержки; административная панель с заказами, возвратами, промокодами, чатами и журналом вебхуков.")
    add_para(doc, "Платёжный модуль обеспечивает полный жизненный цикл оплаты: создание платежа, редирект на шлюз, обработку подписанных вебхуков, выдачу цифровых ключей, повторную оплату, возвраты и сверку статусов. Реализованы идемпотентность на уровне БД и бизнес-логики, блокировки по заказу, транзакционная выдача ключей, проверка суммы и валюты, защита от подделки и повторов событий. Поддерживаются тестовый шлюз ZombiePay Emulator с набором сценариев и реальный адаптер ЮKassa, не доверяющий телу уведомлений.")
    add_para(doc, "Работоспособность подтверждена 41 автоматическим тестом, покрывающим платёжные сценарии, безопасность вебхуков, возвраты, адаптеры и основные пользовательские пути, а также ручной проверкой интерфейса. Подготовлена полная документация: README, руководство по интеграции, протокол тестирования, отчёт об отладке и описание дизайн-системы.")
    add_para(doc, "Направления развития: подключение реальной ЮKassa на боевом стенде, отправка электронных писем с ключами и статусами заказов, расширение админки (аналитика, управление товарами), добавление частичных возвратов по позициям, интеграция с системами антифрода.")
    page_break(doc)

    # ---- Источники ----
    add_heading(doc, "Список использованных источников", 1)
    sources = [
        "Node.js Documentation. Node.js v24 Documentation [Электронный ресурс]. — URL: https://nodejs.org/api/ (дата обращения: 16.12.2026).",
        "Node.js Documentation. Test runner [Электронный ресурс]. — URL: https://nodejs.org/api/test.html (дата обращения: 16.12.2026).",
        "Node.js Documentation. SQLite [Электронный ресурс]. — URL: https://nodejs.org/api/sqlite.html (дата обращения: 16.12.2026).",
        "Express.js Documentation [Электронный ресурс]. — URL: https://expressjs.com/ (дата обращения: 16.12.2026).",
        "EJS Documentation [Электронный ресурс]. — URL: https://ejs.co/ (дата обращения: 16.12.2026).",
        "SQLite Documentation [Электронный ресурс]. — URL: https://www.sqlite.org/docs.html (дата обращения: 16.12.2026).",
        "ЮKassa. HTTP API v3 [Электронный ресурс]. — URL: https://yookassa.ru/developers/api (дата обращения: 16.12.2026).",
        "ЮKassa. Уведомления о событиях [Электронный ресурс]. — URL: https://yookassa.ru/developers/using-api/webhooks (дата обращения: 16.12.2026).",
        "OWASP. Web Security Testing Guide, Cheat Sheet Series [Электронный ресурс]. — URL: https://owasp.org/www-project-web-security-testing-guide/ (дата обращения: 16.12.2026).",
        "MDN Web Docs. Web technology for developers [Электронный ресурс]. — URL: https://developer.mozilla.org/ru/ (дата обращения: 16.12.2026).",
        "RFC 2104. HMAC: Keyed-Hashing for Message Authentication [Электронный ресурс]. — IETF, 1997. — URL: https://www.rfc-editor.org/rfc/rfc2104 (дата обращения: 16.12.2026).",
    ]
    for index, source in enumerate(sources, 1):
        p = doc.add_paragraph(f"{index}. {source}")
        p.paragraph_format.space_after = Pt(4)

    doc.save(str(DOCX_OUT))
    return DOCX_OUT


# ----------------------------------------------------------------------------
# PPTX helpers
# ----------------------------------------------------------------------------

SLIDE_W = PInches(13.333)
SLIDE_H = PInches(7.5)


def set_bg(slide, color):
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = color


def add_textbox(slide, left, top, width, height, text, size=18, bold=False, color=PPT_TEXT, align=PP_ALIGN.LEFT, font="Calibri"):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = True
    tf.margin_left = Emu(0)
    tf.margin_right = Emu(0)
    tf.margin_top = Emu(0)
    tf.margin_bottom = Emu(0)
    p = tf.paragraphs[0]
    p.alignment = align
    run = p.add_run()
    run.text = text
    run.font.size = PPt(size)
    run.font.bold = bold
    run.font.color.rgb = color
    run.font.name = font
    return box


def add_bullet_box(slide, left, top, width, height, items, size=17, color=PPT_TEXT, bullet="▸"):
    box = slide.shapes.add_textbox(left, top, width, height)
    tf = box.text_frame
    tf.word_wrap = True
    tf.margin_left = Emu(0)
    tf.margin_right = Emu(0)
    for index, item in enumerate(items):
        p = tf.paragraphs[0] if index == 0 else tf.add_paragraph()
        p.space_after = PPt(8)
        run = p.add_run()
        run.text = f"{bullet}  {item}" if bullet else item
        run.font.size = PPt(size)
        run.font.color.rgb = color
        run.font.name = "Calibri"
    return box


def add_accent_bar(slide, top=PInches(0.42)):
    bar = slide.shapes.add_shape(1, PInches(0.62), top, PInches(0.09), PInches(0.52))
    bar.fill.solid()
    bar.fill.fore_color.rgb = PPT_ACID
    bar.line.fill.background()


def new_slide(prs, title=None, subtitle=None):
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    set_bg(slide, PPT_BG)
    if title:
        add_accent_bar(slide)
        add_textbox(slide, PInches(0.85), PInches(0.36), PInches(11.8), PInches(0.7), title, size=30, bold=True, color=PPT_TEXT, font="Arial")
    if subtitle:
        add_textbox(slide, PInches(0.86), PInches(1.05), PInches(11.8), PInches(0.45), subtitle, size=15, color=PPT_MUTED)
    add_textbox(slide, PInches(0.65), PInches(7.05), PInches(8), PInches(0.3), "ZombieShop · курсовая работа · 2026", size=10, color=PPT_MUTED)
    return slide


def add_picture_fit(slide, path, left, top, max_w, max_h):
    if not path.exists():
        add_textbox(slide, left, top + max_h / 2, max_w, PInches(0.5), f"[нет файла {path.name}]", size=14, color=PPT_MUTED, align=PP_ALIGN.CENTER)
        return
    from PIL import Image

    with Image.open(path) as img:
        w_px, h_px = img.size
    ratio = min(max_w / w_px, max_h / h_px)
    width = Emu(int(w_px * ratio))
    height = Emu(int(h_px * ratio))
    x = Emu(int(left + (max_w - width) / 2))
    y = Emu(int(top + (max_h - height) / 2))
    pic = slide.shapes.add_picture(str(path), x, y, width, height)
    line = pic.line
    line.color.rgb = PptxRGB(0x2A, 0x3A, 0x22)
    line.width = PPt(1)


def add_card(slide, left, top, width, height, title, text, title_color=PPT_ACID):
    shape = slide.shapes.add_shape(5, left, top, width, height)
    shape.fill.solid()
    shape.fill.fore_color.rgb = PPT_SURFACE
    shape.line.color.rgb = PptxRGB(0x2A, 0x3A, 0x22)
    shape.line.width = PPt(1.25)
    shape.shadow.inherit = False
    tf = shape.text_frame
    tf.word_wrap = True
    tf.margin_left = PInches(0.22)
    tf.margin_right = PInches(0.22)
    tf.margin_top = PInches(0.18)
    tf.margin_bottom = PInches(0.12)
    p1 = tf.paragraphs[0]
    r1 = p1.add_run()
    r1.text = title
    r1.font.size = PPt(17)
    r1.font.bold = True
    r1.font.color.rgb = title_color
    r1.font.name = "Calibri"
    p2 = tf.add_paragraph()
    p2.space_before = PPt(4)
    r2 = p2.add_run()
    r2.text = text
    r2.font.size = PPt(13)
    r2.font.color.rgb = PPT_TEXT
    r2.font.name = "Calibri"
    return shape


def build_pptx():
    prs = Presentation()
    prs.slide_width = SLIDE_W
    prs.slide_height = SLIDE_H

    # 1. Title
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    set_bg(slide, PPT_BG)
    add_textbox(slide, PInches(0.8), PInches(0.75), PInches(8), PInches(0.4), "КУРСОВАЯ РАБОТА · ТЕМА 3", size=14, bold=True, color=PPT_ACID)
    add_textbox(slide, PInches(0.8), PInches(1.45), PInches(11.7), PInches(1.5), "ZombieShop — интернет-магазин цифровых подписок с интегрированным платёжным модулем", size=40, bold=True, color=PPT_TEXT, font="Arial")
    add_textbox(slide, PInches(0.82), PInches(3.45), PInches(7.6), PInches(1.0), "Node.js · Express · EJS · SQLite · ZombiePay Emulator · адаптер ЮKassa", size=18, color=PPT_MUTED)
    add_textbox(slide, PInches(0.82), PInches(5.6), PInches(7), PInches(0.4), "Выполнил: ____________________", size=14, color=PPT_TEXT)
    add_textbox(slide, PInches(0.82), PInches(6.05), PInches(7), PInches(0.4), "2026", size=14, color=PPT_MUTED)
    logo = ROOT / "public" / "img" / "logo.png"
    if logo.exists():
        slide.shapes.add_picture(str(logo), PInches(9.6), PInches(2.6), height=PInches(3.1))

    # 2. Цель и задачи
    slide = new_slide(prs, "Цель и задачи", "Разработать магазин цифровых подписок с полным платёжным циклом")
    add_card(slide, PInches(0.65), PInches(1.75), PInches(5.9), PInches(4.7), "Цель", "Веб-приложение интернет-магазина с интегрированным платёжным модулем: тестовый шлюз ZombiePay Emulator и готовый адаптер реального провайдера ЮKassa.", title_color=PPT_ACID)
    add_bullet_box(slide, PInches(6.95), PInches(1.8), PInches(5.8), PInches(4.8), [
        "Витрина: каталог, поиск, фильтры, карточка, корзина, промокоды",
        "Оформление заказа и онлайн-оплата с выдачей ключей",
        "Личный кабинет, избранное, отзывы, чат поддержки",
        "Админка: заказы, возвраты, промокоды, чаты, вебхуки",
        "Вебхуки: HMAC, идемпотентность, сверка, возвраты",
        "41 автоматический тест и полная документация",
    ], size=17)

    # 3. Стек и архитектура
    slide = new_slide(prs, "Стек и архитектура", "Монолит с серверным рендерингом и выделенным платёжным сервисом")
    add_bullet_box(slide, PInches(0.65), PInches(1.75), PInches(5.9), PInches(4.8), [
        "Node.js 24 (ESM), Express 4, EJS, express-session",
        "SQLite через встроенный node:sqlite, 19 таблиц",
        "Vanilla JS и CSS без сборщика, локальные шрифты",
        "PaymentService + адаптеры emulator / yookassa",
        "Отдельный процесс эмулятора шлюза ZombiePay (порт 4000)",
        "Конфигурация через переменные окружения (.env)",
    ], size=17)
    add_card(slide, PInches(6.95), PInches(1.75), PInches(5.8), PInches(2.25), "Магазин :3000", "routes/ · store/ · services/ · views/ · public/\nCSRF, сессии в SQLite, SEO-файлы, страница оплаты и возврата")
    add_card(slide, PInches(6.95), PInches(4.2), PInches(5.8), PInches(2.25), "Шлюз ZombiePay :4000", "API платежей и возвратов, HTML-страница оплаты, 6 тестовых сценариев, доставка вебхуков с повторами", title_color=PptxRGB(0xFF, 0x8A, 0x3D))

    # 4. Витрина (скриншот главной)
    slide = new_slide(prs, "Витрина: главная страница", "Авторская тёмная «токсичная» тема и маскот-логотип")
    add_picture_fit(slide, SHOTS / "home.png", PInches(0.65), PInches(1.65), PInches(8.3), PInches(5.25))
    add_bullet_box(slide, PInches(9.2), PInches(1.9), PInches(3.6), PInches(4.7), [
        "Hero с маскотом и стикерами",
        "20 товаров в 5 категориях",
        "Хиты, новинки, «Как это работает», FAQ",
        "Поиск и корзина в шапке",
        "Виджет чата поддержки",
        "Адаптивность и reduced-motion",
    ], size=15)

    # 5. Каталог
    slide = new_slide(prs, "Каталог и карточка товара", "Поиск, фильтры, сортировка, тарифы и отзывы")
    add_picture_fit(slide, SHOTS / "catalog.png", PInches(0.65), PInches(1.65), PInches(6.05), PInches(4.05))
    add_picture_fit(slide, SHOTS / "product.png", PInches(6.9), PInches(1.65), PInches(5.85), PInches(4.05))
    add_bullet_box(slide, PInches(0.65), PInches(5.9), PInches(12.1), PInches(1.0), [
        "Обложки 20 SVG генерируются скриптом; бейджи «Хит продаж», «Новинка», «Выгода»; JSON-LD Product; отзывы только от покупателей; похожие товары",
    ], size=14)

    # 6. Корзина и заказ
    slide = new_slide(prs, "Корзина, промокоды и заказ", "От выбора тарифа до страницы заказа с ключами")
    add_bullet_box(slide, PInches(0.65), PInches(1.8), PInches(6.1), PInches(4.8), [
        "Корзина: количество, удаление, итог со скидкой",
        "Промокоды BRAINS10, ZOMBIE500, SLIME15",
        "Гостевое оформление или заказ из личного кабинета",
        "Проверка e-mail, фиксация цен и скидки в заказе",
        "Страница заказа: статус, таймлайн оплаты, ключи, возврат",
        "Секретный токен доступа к гостевому заказу",
    ], size=17)
    add_card(slide, PInches(7.05), PInches(1.8), PInches(5.7), PInches(2.2), "Оформление", "Состав заказа, контактные данные, переход к оплате через POST /order/:id/pay")
    add_card(slide, PInches(7.05), PInches(4.2), PInches(5.7), PInches(2.2), "Выдача ключей", "Коды ZMB-XXXX-XXXX-XXXX с кнопкой копирования; остатки и продажи обновляются в одной транзакции с оплатой")

    # 7. Платёжный модуль: последовательность
    slide = new_slide(prs, "Платёжный модуль: сценарий оплаты", "Подтверждение только по данным шлюза — вебхук или сверка по API")
    steps = [
        ("1. Создание платежа", "POST /order/:id/pay → startPayment → adapter.createPayment с Idempotence-Key"),
        ("2. Оплата в шлюзе", "Редирект на confirmation_url → тестовая карта → succeeded / canceled"),
        ("3. Вебхук", "HMAC-SHA256, окно ±300 с, X-Event-Id; транзакция: платёж, заказ, остатки, ключи"),
        ("4. Возврат на сайт", "/pay/return опрашивает /api/orders/:id/status; syncOrder сверяет статус"),
    ]
    top = PInches(1.75)
    for index, (title, text) in enumerate(steps):
        add_card(slide, PInches(0.65), top + PInches(index * 1.3), PInches(12.1), PInches(1.12), title, text)
    add_textbox(slide, PInches(0.65), PInches(7.0), PInches(12), PInches(0.3), "Статусы заказа: awaiting_payment → paid / payment_failed → refund_pending → refunded", size=13, color=PPT_ACID)

    # 8. Безопасность и идемпотентность
    slide = new_slide(prs, "Надёжность и безопасность платежей", "Защита от подделки, повторов и рассинхронизации статусов")
    cards = [
        ("Подпись вебхуков", "HMAC-SHA256 по сырому телу, timingSafeEqual, окно ±300 с, сверка X-Event-Id"),
        ("Идемпотентность", "Уникальный (provider, event_id); ключи zshop-… и return-…; duplicate не меняет данные"),
        ("Проверка суммы", "Сумма и валюта события сверяются с платежом; иначе rejected, заказ не оплачен"),
        ("Конфликты состояний", "Успех после отмены и отмена после успеха игнорируются"),
        ("Блокировки и транзакции", "withLock по заказу; атомарная выдача ключей и списание остатков"),
        ("Сверка и возвраты", "syncOrder по API; заявка → одобрение → возврат; защита от двойного возврата"),
    ]
    positions = [(0.65, 1.75), (6.9, 1.75), (0.65, 3.55), (6.9, 3.55), (0.65, 5.35), (6.9, 5.35)]
    for (title, text), (x, y) in zip(cards, positions):
        add_card(slide, PInches(x), PInches(y), PInches(5.8), PInches(1.6), title, text)

    # 9. Тестовые сценарии
    slide = new_slide(prs, "ZombiePay Emulator: тестовые сценарии", "Каждая карта проверяет отдельный аспект надёжности")
    rows = [
        ("4242 4242 4242 4242", "Успешная оплата, вебхук через пару секунд"),
        ("4000 0000 0000 0002", "Недостаточно средств → повторная оплата"),
        ("4000 0000 0000 0119", "Сбой шлюза, вебхук потерян → сверка по API"),
        ("4000 0000 0000 0127", "Успех, вебхук с задержкой → сверка раньше вебхука"),
        ("4000 0000 0000 0101", "Успех, дубль вебхука → duplicate, без дублей ключей"),
    ]
    top = PInches(1.8)
    for index, (card, text) in enumerate(rows):
        y = top + PInches(index * 0.95)
        add_card(slide, PInches(0.65), y, PInches(4.2), PInches(0.8), card, "", title_color=PptxRGB(0xFF, 0xD2, 0x3F))
        add_textbox(slide, PInches(5.1), y + PInches(0.22), PInches(7.6), PInches(0.5), text, size=17)
    add_textbox(slide, PInches(0.65), PInches(6.75), PInches(12), PInches(0.4), "Кнопка «Отменить платёж» → payment_failed, доступна повторная попытка", size=14, color=PPT_MUTED)

    # 10. Адаптер ЮKassa
    slide = new_slide(prs, "Адаптер ЮKassa", "Единый интерфейс провайдера: emulator и yookassa")
    add_bullet_box(slide, PInches(0.65), PInches(1.8), PInches(6.1), PInches(4.8), [
        "Интерфейс: createPayment, getPayment, createRefund, getRefund, verifyWebhook",
        "HTTP Basic (shopId:secretKey), Idempotence-Key, API v3",
        "Маппинг cancellation_details.reason в код и текст ошибки",
        "Ошибки: PaymentGatewayError { code, retryable, httpStatus }",
        "Переключение: PAYMENT_PROVIDER=yookassa + ключи в .env",
    ], size=17)
    add_card(slide, PInches(7.05), PInches(1.8), PInches(5.7), PInches(2.15), "Ключевая особенность", "ЮKassa не подписывает уведомления — адаптер не доверяет телу вебхука")
    add_card(slide, PInches(7.05), PInches(4.2), PInches(5.7), PInches(2.2), "Как это работает", "По object.id вызывается getPayment / getRefund, событие строится по ответу API: подделанный payment.succeeded при статусе pending не оплатит заказ", title_color=PptxRGB(0xFF, 0x8A, 0x3D))

    # 11. Админка и возвраты
    slide = new_slide(prs, "Админка, возвраты и чат поддержки", "Оператор управляет заказами и общением без доступа к коду")
    add_bullet_box(slide, PInches(0.65), PInches(1.8), PInches(6.1), PInches(4.8), [
        "Сводка: выручка, статусы заказов, заявки, неотвеченные чаты",
        "Заказы: платежи, ключи, «Сверить со шлюзом», прямой возврат",
        "Возвраты: одобрение / отклонение заявки с комментарием",
        "Промокоды: создание, включение, удаление",
        "Чаты: переписка и ответы в реальном времени",
        "Журнал вебхуков, включая отклонённые подписи",
    ], size=17)
    add_picture_fit(slide, SHOTS / "admin-login.png", PInches(7.05), PInches(1.8), PInches(5.7), PInches(4.3))

    # 12. Тестирование
    slide = new_slide(prs, "Тестирование", "41 автоматический тест на node:test · изолированные стенды")
    add_card(slide, PInches(0.65), PInches(1.75), PInches(2.8), PInches(1.6), "41", "тест пройден", title_color=PPT_ACID)
    add_card(slide, PInches(3.65), PInches(1.75), PInches(2.8), PInches(1.6), "5", "наборов тестов", title_color=PPT_ACID)
    add_card(slide, PInches(6.65), PInches(1.75), PInches(2.8), PInches(1.6), "~10 с", "полный прогон", title_color=PPT_ACID)
    add_card(slide, PInches(9.65), PInches(1.75), PInches(3.1), PInches(1.6), "0", "проваленных", title_color=PPT_ACID)
    add_table_rows = [
        ("adapters.test.js", "8", "Адаптеры эмулятора и ЮKassa через stub-сервер"),
        ("payment-flow.test.js", "9", "Сквозные сценарии оплаты через HTTP"),
        ("webhooks-security.test.js", "11", "Подпись, replay, сумма, конфликты, CSRF"),
        ("refunds.test.js", "6", "Заявки, одобрение, отклонение, доступ"),
        ("site.test.js", "7", "Страницы, каталог, корзина, отзывы, чат, вход"),
    ]
    top = PInches(3.65)
    for index, (name, count, desc) in enumerate(add_table_rows):
        y = top + PInches(index * 0.6)
        add_textbox(slide, PInches(0.65), y, PInches(3.4), PInches(0.4), name, size=15, bold=True, color=PPT_ACID, font="Consolas")
        add_textbox(slide, PInches(4.1), y, PInches(0.6), PInches(0.4), count, size=15, bold=True)
        add_textbox(slide, PInches(4.8), y, PInches(7.9), PInches(0.4), desc, size=15)
    add_textbox(slide, PInches(0.65), PInches(6.8), PInches(12), PInches(0.3), "npm test · npm run protocol → docs/testing/protocol.md", size=13, color=PPT_MUTED, font="Consolas")

    # 13. Дизайн и документация
    slide = new_slide(prs, "Интерфейс, доступность и документация", "Единая дизайн-система и знания внутри проекта")
    add_bullet_box(slide, PInches(0.65), PInches(1.8), PInches(6.1), PInches(4.8), [
        "CSS-токены тёмной темы, Russo One / Rubik / JetBrains Mono",
        "Адаптивность 1024 / 760 / 480 px, мобильное меню",
        "Доступность: skip-link, фокус, aria, prefers-reduced-motion",
        "SEO: meta/OG, canonical, JSON-LD, robots.txt, sitemap.xml",
        "Документация на сайте /docs из Markdown",
        "DOCX-записка и PPTX-презентация собираются скриптом",
    ], size=16)
    add_picture_fit(slide, SHOTS / "docs.png", PInches(7.05), PInches(1.8), PInches(5.7), PInches(4.6))

    # 14. Итоги
    slide = new_slide(prs, "Итоги", "Полный цикл электронной коммерции реализован и проверен")
    add_bullet_box(slide, PInches(0.65), PInches(1.85), PInches(12.0), PInches(3.6), [
        "Витрина, личный кабинет, чат поддержки и админка работают end-to-end",
        "Платёжный модуль: ZombiePay Emulator + адаптер ЮKassa, вебхуки, сверка, возвраты",
        "Надёжность: HMAC, идемпотентность, транзакции, блокировки, проверка сумм",
        "41 тест, протокол тестирования, отчёт об отладке, записка и презентация",
    ], size=20)
    add_card(slide, PInches(0.65), PInches(5.55), PInches(12.1), PInches(1.15), "Развитие", "Боевая ЮKassa, e-mail-уведомления, управление товарами в админке, частичные возвраты по позициям, аналитика")
    add_textbox(slide, PInches(0.65), PInches(6.95), PInches(12), PInches(0.35), "Спасибо за внимание!", size=16, bold=True, color=PPT_ACID)

    prs.save(str(PPTX_OUT))
    return PPTX_OUT


if __name__ == "__main__":
    docx_path = build_docx()
    print(f"DOCX: {docx_path}")
    pptx_path = build_pptx()
    print(f"PPTX: {pptx_path}")
