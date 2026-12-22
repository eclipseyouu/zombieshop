from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "docs" / "presentation" / "ZombieShop.pptx"

BG = RGBColor(0x09, 0x0B, 0x09)
PANEL = RGBColor(0x12, 0x15, 0x12)
PANEL2 = RGBColor(0x19, 0x1D, 0x19)
LINE = RGBColor(0x2B, 0x33, 0x2B)
LIME = RGBColor(0xB5, 0xF6, 0x43)
LIME2 = RGBColor(0xCE, 0xFF, 0x77)
TEXT = RGBColor(0xF5, 0xF7, 0xF3)
MUTED = RGBColor(0x93, 0x9B, 0x94)
RED = RGBColor(0xFF, 0x74, 0x74)

W = Inches(13.333)
H = Inches(7.5)


def add_bg(slide):
    shape = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, W, H)
    shape.fill.solid()
    shape.fill.fore_color.rgb = BG
    shape.line.fill.background()
    shape.shadow.inherit = False
    return shape


def add_rect(slide, x, y, w, h, fill, line=None, radius=False):
    shape = slide.shapes.add_shape(
        MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE, x, y, w, h
    )
    shape.fill.solid()
    shape.fill.fore_color.rgb = fill
    if line is None:
        shape.line.fill.background()
    else:
        shape.line.color.rgb = line
        shape.line.width = Pt(1)
    shape.shadow.inherit = False
    return shape


def add_text(slide, text, x, y, w, h, size=20, color=TEXT, bold=False,
             align=PP_ALIGN.LEFT, font="Arial", spacing=1.0, anchor=MSO_ANCHOR.TOP):
    box = slide.shapes.add_textbox(x, y, w, h)
    tf = box.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    lines = text.split("\n")
    for i, line in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        p.line_spacing = spacing
        p.space_after = Pt(4)
        run = p.add_run()
        run.text = line
        run.font.name = font
        run.font.size = Pt(size)
        run.font.bold = bold
        run.font.color.rgb = color
    return box


def add_bullets(slide, items, x, y, w, h, size=20, color=TEXT, gap=10, bullet_color=LIME):
    box = slide.shapes.add_textbox(x, y, w, h)
    tf = box.text_frame
    tf.word_wrap = True
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    for i, item in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.space_after = Pt(gap)
        p.line_spacing = 1.08
        marker = p.add_run()
        marker.text = "▸ "
        marker.font.name = "Arial"
        marker.font.size = Pt(size)
        marker.font.bold = True
        marker.font.color.rgb = bullet_color
        run = p.add_run()
        run.text = item
        run.font.name = "Arial"
        run.font.size = Pt(size)
        run.font.color.rgb = color
    return box


def add_footer(slide, index):
    add_rect(slide, Inches(0), Inches(7.28), W, Inches(0.01), LINE)
    add_text(slide, "ZombieShop · ZombiePay · 2026", Inches(0.6), Inches(7.32),
             Inches(6), Inches(0.25), size=10, color=MUTED)
    add_text(slide, f"{index:02d}", Inches(12.4), Inches(7.32), Inches(0.4), Inches(0.25),
             size=10, color=LIME, bold=True, align=PP_ALIGN.RIGHT)


def add_title(slide, kicker, title):
    add_text(slide, kicker.upper(), Inches(0.7), Inches(0.45), Inches(8), Inches(0.3),
             size=11, color=LIME, bold=True)
    add_text(slide, title, Inches(0.7), Inches(0.78), Inches(11.8), Inches(0.8),
             size=32, color=TEXT, bold=True)
    add_rect(slide, Inches(0.7), Inches(1.62), Inches(1.2), Inches(0.05), LIME)


def add_image_fit(slide, rel_path, x, y, max_w, max_h, border=True):
    path = (ROOT / rel_path).resolve()
    if not path.exists():
        add_text(slide, f"Нет изображения: {rel_path}", x, y, max_w, max_h, size=14, color=RED)
        return None
    from PIL import Image
    with Image.open(path) as img:
        iw, ih = img.size
    ratio = min(max_w / iw, max_h / ih)
    width = int(iw * ratio)
    height = int(ih * ratio)
    left = x + int((max_w - width) / 2)
    top = y + int((max_h - height) / 2)
    if border:
        add_rect(slide, left - Inches(0.06), top - Inches(0.06),
                 width + Inches(0.12), height + Inches(0.12), PANEL2, LINE, radius=True)
    return slide.shapes.add_picture(str(path), left, top, width=width, height=height)


def add_table(slide, rows, x, y, w, col_widths=None, size=15, row_h=Inches(0.5)):
    n_rows = len(rows)
    n_cols = len(rows[0])
    shape = slide.shapes.add_table(n_rows, n_cols, x, y, w, row_h * n_rows)
    table = shape.table
    if col_widths:
        for i, cw in enumerate(col_widths):
            table.columns[i].width = cw
    for r, row in enumerate(rows):
        for c, value in enumerate(row):
            cell = table.cell(r, c)
            cell.fill.solid()
            cell.fill.fore_color.rgb = PANEL2 if r == 0 else PANEL
            cell.margin_left = Inches(0.12)
            cell.margin_right = Inches(0.12)
            cell.margin_top = Inches(0.06)
            cell.margin_bottom = Inches(0.06)
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            tf = cell.text_frame
            tf.word_wrap = True
            p = tf.paragraphs[0]
            run = p.add_run()
            run.text = value
            run.font.name = "Arial"
            run.font.size = Pt(size)
            run.font.bold = r == 0
            run.font.color.rgb = LIME if r == 0 else TEXT
    return table


def set_notes(slide, text):
    slide.notes_slide.notes_text_frame.text = text


def build():
    prs = Presentation()
    prs.slide_width = W
    prs.slide_height = H
    blank = prs.slide_layouts[6]
    slides = []

    def new_slide():
        s = prs.slides.add_slide(blank)
        add_bg(s)
        slides.append(s)
        return s

    # 1. Title
    s = new_slide()
    add_rect(s, Inches(0), Inches(0), Inches(0.12), H, LIME)
    add_text(s, "УЧЕБНЫЙ FULLSTACK-ПРОЕКТ", Inches(0.9), Inches(1.1), Inches(8), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_text(s, "ZombieShop", Inches(0.9), Inches(1.6), Inches(8.2), Inches(1.2),
             size=66, color=TEXT, bold=True)
    add_text(s, "Интернет-магазин цифровых товаров\nс платёжным шлюзом ZombiePay",
             Inches(0.9), Inches(3.0), Inches(7.6), Inches(1.2), size=25, color=LIME2, spacing=1.15)
    add_text(s, "Node.js · Express · EJS · SQLite · HMAC · Playwright",
             Inches(0.9), Inches(4.55), Inches(7.6), Inches(0.4), size=14, color=MUTED)
    add_rect(s, Inches(0.9), Inches(5.2), Inches(4.2), Inches(0.03), LINE)
    add_text(s, "2026", Inches(0.9), Inches(5.45), Inches(2), Inches(0.4),
             size=18, color=TEXT, bold=True)
    add_image_fit(s, "public/images/mascot/zombie.png", Inches(8.3), Inches(0.7),
                  Inches(4.4), Inches(6.2), border=False)
    set_notes(s, "Добрый день. Тема работы — интернет-магазин цифровых товаров ZombieShop и собственный тестовый платёжный шлюз ZombiePay. Проект показывает полный цикл: от каталога и корзины до подписанных webhook, выдачи ключей и возвратов.")

    # 2. Relevance
    s = new_slide()
    add_title(s, "01 · Актуальность", "Почему это важно")
    cards = [
        ("Мгновенная выдача", "Цифровой товар должен быть доступен сразу после оплаты."),
        ("Защита от дублей", "Повторный webhook не должен выдавать товар дважды."),
        ("Прозрачность", "Каждый платёж, возврат и статус должны быть видны."),
        ("Воспроизводимость", "Учебный шлюз позволяет показать успех и отказ без реальных денег."),
    ]
    for i, (title, body) in enumerate(cards):
        x = Inches(0.7 + (i % 2) * 6.15)
        y = Inches(2.0 + (i // 2) * 2.3)
        add_rect(s, x, y, Inches(5.75), Inches(1.95), PANEL, LINE, radius=True)
        add_text(s, f"0{i + 1}", x + Inches(0.3), y + Inches(0.2), Inches(0.8), Inches(0.4),
                 size=16, color=LIME, bold=True)
        add_text(s, title, x + Inches(0.3), y + Inches(0.58), Inches(5.1), Inches(0.4),
                 size=20, color=TEXT, bold=True)
        add_text(s, body, x + Inches(0.3), y + Inches(1.02), Inches(5.1), Inches(0.8),
                 size=14, color=MUTED)
    set_notes(s, "Актуальность связана с особенностями цифровых товаров: нет логистики, но критичны скорость выдачи и защита от повторной обработки платежа. Реальный эквайринг требует договоров, поэтому для демонстрации используется собственный шлюз.")

    # 3. Goal and tasks
    s = new_slide()
    add_title(s, "02 · Цель", "Цель и задачи")
    add_rect(s, Inches(0.7), Inches(1.95), Inches(5.2), Inches(4.9), PANEL, LINE, radius=True)
    add_text(s, "Цель", Inches(1.0), Inches(2.2), Inches(4.5), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_text(s, "Реализовать полный цикл покупки цифрового товара: от каталога до выдачи ключей и возврата.",
             Inches(1.0), Inches(2.6), Inches(4.5), Inches(2.4), size=22, color=TEXT, bold=True, spacing=1.2)
    add_text(s, "Отдельный платёжный шлюз\nПодписанные webhook\nАдминка и поддержка\nТесты и документация",
             Inches(1.0), Inches(4.9), Inches(4.5), Inches(1.6), size=15, color=MUTED, spacing=1.4)
    add_text(s, "Задачи", Inches(6.35), Inches(2.0), Inches(3), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_bullets(s, [
        "Витрина, каталог, корзина, промокоды",
        "Заказ с Idempotency-Key и резервом",
        "Оплата и повторная оплата",
        "HMAC-webhook и сверка платежа",
        "Выдача ключей и возвраты",
        "Личный кабинет и поддержка",
        "Админ-панель и журналы",
        "64 автотеста, 30 e2e-проверок",
    ], Inches(6.35), Inches(2.45), Inches(6.1), Inches(4.4), size=17, gap=8)
    set_notes(s, "Цель — собрать работающий учебный магазин, а не только интерфейс. Задачи охватывают витрину, заказ, платёжный модуль, webhook, выдачу, возвраты, админку, тесты и документацию.")

    # 4. Existing solutions
    s = new_slide()
    add_title(s, "03 · Анализ", "Существующие решения")
    add_table(s, [
        ["Решение", "Сильные стороны", "Ограничение"],
        ["Shopify / WooCommerce", "Готовый магазин и оплата", "Внутренняя логика скрыта"],
        ["OpenCart / Bitrix", "Большая функциональность", "Сложность и перегруженность"],
        ["React + API", "Современный фронтенд", "Часто нет реальных webhook"],
        ["Stripe / YooKassa", "Реальный протокол", "Нужны ключи и внешняя сеть"],
    ], Inches(0.7), Inches(2.0), Inches(11.9),
        [Inches(3.2), Inches(4.0), Inches(4.7)], size=15, row_h=Inches(0.72))
    add_rect(s, Inches(0.7), Inches(5.7), Inches(11.9), Inches(0.9), PANEL, LIME, radius=True)
    add_text(s, "Вывод: собственный магазин + собственный эмулятор шлюза даёт полный контроль над сценариями и не требует реальных денег.",
             Inches(1.0), Inches(5.9), Inches(11.3), Inches(0.5), size=16, color=LIME2, bold=True)
    set_notes(s, "Готовые платформы закрывают функциональность, но скрывают платежную логику. Учебные SPA-проекты часто не имеют настоящих webhook. Поэтому выбрана собственная реализация с отдельным шлюзом.")

    # 5. Functional requirements
    s = new_slide()
    add_title(s, "04 · Требования", "Что умеет система")
    left = [
        "Каталог, поиск, фильтры, сортировка",
        "Гостевая и пользовательская корзина",
        "Промокоды и серверный пересчёт",
        "Заказ с Idempotency-Key",
        "Восемь сценариев оплаты",
    ]
    right = [
        "HMAC-webhook и дедупликация",
        "Сверка суммы, валюты и заказа",
        "Выдача ключей demo и inventory",
        "Возвраты и повтор операции",
        "Отзывы, поддержка, админка",
    ]
    add_bullets(s, left, Inches(0.8), Inches(2.1), Inches(5.6), Inches(4.2), size=19, gap=16)
    add_bullets(s, right, Inches(6.9), Inches(2.1), Inches(5.6), Inches(4.2), size=19, gap=16)
    add_rect(s, Inches(6.55), Inches(2.0), Inches(0.03), Inches(4.5), LINE)
    add_text(s, "FR-01 … FR-18", Inches(0.8), Inches(6.35), Inches(4), Inches(0.35),
             size=13, color=LIME, bold=True)
    set_notes(s, "Функциональные требования покрывают весь путь покупателя и администратора. Отдельно выделены идемпотентность, сценарии оплаты, webhook и выдача — это ядро проекта.")

    # 6. Stack
    s = new_slide()
    add_title(s, "05 · Технологии", "Технологический стек")
    add_table(s, [
        ["Слой", "Технологии"],
        ["Сервер", "Node.js 24, Express 4, EJS, ESM"],
        ["База", "SQLite, node:sqlite, WAL, SAVEPOINT"],
        ["Клиент", "CSS-переменные, ванильный JS, lucide"],
        ["Платежи", "ZombiePay, HMAC-SHA256, REST"],
        ["Тесты", "node:test, supertest, playwright-core"],
        ["Документация", "Markdown, Mermaid, DOCX, PPTX"],
    ], Inches(0.8), Inches(1.95), Inches(8.2), [Inches(2.2), Inches(6.0)], size=15, row_h=Inches(0.62))
    add_rect(s, Inches(9.5), Inches(1.95), Inches(3.1), Inches(4.35), PANEL, LINE, radius=True)
    add_text(s, "Почему", Inches(9.8), Inches(2.2), Inches(2.5), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_text(s, "Без сборки\nБез внешней СУБД\nБыстрый запуск\nПолный контроль\nВоспроизводимые тесты",
             Inches(9.8), Inches(2.65), Inches(2.5), Inches(3.2), size=15, color=TEXT, spacing=1.5)
    set_notes(s, "Стек выбран из требования простого локального запуска. Node 24 даёт встроенный SQLite, EJS — серверный рендеринг без сборки, playwright-core — реальный браузер без отдельной загрузки Chromium.")

    # 7. Architecture
    s = new_slide()
    add_title(s, "06 · Архитектура", "Два независимых приложения")
    add_image_fit(s, "docs/diagrams/png/01-architecture.png", Inches(0.7), Inches(1.9),
                  Inches(11.9), Inches(4.9))
    add_text(s, "ZombieShop :3000  ·  ZombiePay :4000  ·  отдельные базы  ·  HTTP + HMAC",
             Inches(0.7), Inches(6.85), Inches(11.9), Inches(0.3), size=13, color=MUTED)
    set_notes(s, "Архитектура намеренно разделена на два приложения. Шлюз ведёт себя как внешний сервис: у него своя база, API, страница оплаты и воркер webhook. Магазин общается с ним только по HTTP.")

    # 8. DB
    s = new_slide()
    add_title(s, "07 · Данные", "Структура базы данных")
    add_image_fit(s, "docs/diagrams/png/02-er.png", Inches(0.6), Inches(1.85),
                  Inches(9.0), Inches(5.1))
    add_rect(s, Inches(9.9), Inches(2.0), Inches(2.8), Inches(4.4), PANEL, LINE, radius=True)
    for i, (num, label) in enumerate((("22", "таблицы магазина"), ("3", "таблицы шлюза"),
                                      ("1", "резерв = 1 заказ + тариф"), ("0", "секретов в Git"))):
        y = Inches(2.25 + i * 1.0)
        add_text(s, num, Inches(10.15), y, Inches(0.7), Inches(0.45), size=26, color=LIME, bold=True)
        add_text(s, label, Inches(10.95), y + Inches(0.08), Inches(1.6), Inches(0.6), size=12, color=MUTED)
    set_notes(s, "В базе магазина 22 таблицы, в шлюзе — три. Ключевые ограничения: уникальные ключи идемпотентности, уникальный event_id, частичный уникальный индекс на активную заявку возврата, внешние ключи и CHECK-статусы.")

    # 9. Interface
    s = new_slide()
    add_title(s, "08 · Интерфейс", "Витрина магазина")
    add_image_fit(s, "docs/screenshots/01-home-desktop.png", Inches(0.7), Inches(1.9),
                  Inches(8.4), Inches(5.0))
    add_rect(s, Inches(9.4), Inches(2.0), Inches(3.3), Inches(4.4), PANEL, LINE, radius=True)
    add_text(s, "Дизайн", Inches(9.7), Inches(2.25), Inches(2.7), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_bullets(s, ["Тёмная тема", "Лаймовые акценты", "Маскот", "Крупная типографика", "Адаптив от 390 px"],
                Inches(9.7), Inches(2.7), Inches(2.7), Inches(3.3), size=14, gap=10)
    set_notes(s, "Интерфейс перенесён из HTML-прототипа: тёмный фон, лаймовые акценты, маскот и крупная типографика. Проверены desktop и mobile-версии, все изображения и шрифты локальные.")

    # 10. ZombiePay
    s = new_slide()
    add_title(s, "09 · Платёжный шлюз", "ZombiePay")
    add_image_fit(s, "docs/screenshots/07-zombiepay.png", Inches(0.7), Inches(1.95),
                  Inches(7.4), Inches(4.9))
    add_bullets(s, [
        "Мерчант-API с Bearer-ключом",
        "Идемпотентность платежей",
        "Восемь сценариев оплаты",
        "Возвраты и имитация отказа",
        "Очередь webhook и повторы",
        "Дашборд и журнал событий",
    ], Inches(8.5), Inches(2.1), Inches(4.2), Inches(4.2), size=16, gap=12)
    set_notes(s, "ZombiePay — отдельное приложение. Оно принимает платежи по API, показывает страницу оплаты и умеет имитировать успех, отказ, недостаток средств, отмену, истечение, задержку, дубликат и повтор webhook.")

    # 11. Payment flow
    s = new_slide()
    add_title(s, "10 · Платёж", "Схема успешной покупки")
    add_image_fit(s, "docs/diagrams/png/04-sequence-success.png", Inches(0.7), Inches(1.85),
                  Inches(11.9), Inches(5.15))
    add_text(s, "Заказ → платёж → checkout → webhook/сверка → выдача ключей",
             Inches(0.7), Inches(6.9), Inches(11.9), Inches(0.3), size=13, color=LIME, bold=True)
    set_notes(s, "Поток начинается с заказа и резерва. Магазин создаёт платёж, покупатель уходит на checkout, после оплаты магазин получает webhook или сам сверяет статус по возвращении. Только после сверки выдаются ключи.")

    # 12. Webhook
    s = new_slide()
    add_title(s, "11 · Webhook", "Подпись, сверка и защита от дублей")
    add_image_fit(s, "docs/diagrams/png/06-webhook-duplicate.png", Inches(0.6), Inches(1.85),
                  Inches(8.7), Inches(5.1))
    add_rect(s, Inches(9.6), Inches(2.0), Inches(3.1), Inches(4.4), PANEL, LINE, radius=True)
    add_text(s, "Порядок", Inches(9.9), Inches(2.25), Inches(2.5), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_bullets(s, ["HMAC + timestamp", "Дедупликация event_id", "Сверка через API", "Сумма, валюта, заказ", "401 / 400 / 502 / 200"],
                Inches(9.9), Inches(2.7), Inches(2.5), Inches(3.4), size=13, gap=9)
    set_notes(s, "Webhook защищён HMAC-подписью и timestamp. После проверки магазин обязан сверить платёж через API шлюза и только потом менять заказ. Дедупликация по event_id не даёт выдать товар дважды.")

    # 13. Delivery and refunds
    s = new_slide()
    add_title(s, "12 · Выдача и возвраты", "Ключи и деньги")
    add_image_fit(s, "docs/diagrams/png/07-refund.png", Inches(0.6), Inches(1.85),
                  Inches(7.9), Inches(5.1))
    add_rect(s, Inches(8.8), Inches(1.95), Inches(3.9), Inches(4.5), PANEL, LINE, radius=True)
    add_text(s, "Выдача", Inches(9.1), Inches(2.2), Inches(3.3), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_text(s, "demo: ZMB-XXXX-XXXX-XXXX\ninventory: атомарный ключ\nнехватка → заказ paid\nповтор выдачи безопасен",
             Inches(9.1), Inches(2.6), Inches(3.3), Inches(1.8), size=14, color=TEXT, spacing=1.35)
    add_text(s, "Возврат", Inches(9.1), Inches(4.35), Inches(3.3), Inches(0.4),
             size=13, color=LIME, bold=True)
    add_text(s, "заявка → одобрение → API\nошибка → повтор\nуспех → refunded",
             Inches(9.1), Inches(4.75), Inches(3.3), Inches(1.4), size=14, color=TEXT, spacing=1.35)
    set_notes(s, "Выдача работает в двух режимах: демо генерирует коды, inventory атомарно забирает ключи со склада. При нехватке заказ остаётся оплаченным, админ повторяет выдачу. Возврат проходит через заявку и API шлюза; ошибка провайдера не уничтожает заявку.")

    # 14. Testing
    s = new_slide()
    add_title(s, "13 · Тестирование", "Проверено автоматически")
    add_table(s, [
        ["Уровень", "Количество", "Результат"],
        ["Модульные", "23", "PASS"],
        ["Шлюз", "11", "PASS"],
        ["Интеграционные", "18", "PASS"],
        ["Безопасность", "12", "PASS"],
        ["Браузерные", "30", "PASS"],
    ], Inches(0.7), Inches(2.0), Inches(6.4), [Inches(2.9), Inches(2.0), Inches(1.5)], size=16, row_h=Inches(0.62))
    add_rect(s, Inches(7.5), Inches(2.0), Inches(5.1), Inches(4.1), PANEL, LIME, radius=True)
    add_text(s, "64 / 64", Inches(7.8), Inches(2.35), Inches(4.5), Inches(1.0),
             size=52, color=LIME, bold=True)
    add_text(s, "автоматических тестов", Inches(7.8), Inches(3.35), Inches(4.5), Inches(0.4),
             size=17, color=TEXT)
    add_text(s, "30 браузерных проверок\n16 скриншотов\n0 ошибок консоли и HTTP ≥ 400",
             Inches(7.8), Inches(4.0), Inches(4.5), Inches(1.6), size=16, color=MUTED, spacing=1.35)
    set_notes(s, "Тестирование многоуровневое: 23 модульных, 11 тестов шлюза, 18 интеграционных, 12 тестов безопасности и 30 браузерных проверок. Все 64 автотеста и все e2e-проверки проходят.")

    # 15. Results
    s = new_slide()
    add_title(s, "14 · Результаты", "Что получилось")
    add_image_fit(s, "docs/screenshots/10-account.png", Inches(0.7), Inches(1.95),
                  Inches(5.6), Inches(4.7))
    add_image_fit(s, "docs/screenshots/13-admin-dashboard.png", Inches(6.8), Inches(1.95),
                  Inches(5.8), Inches(4.7))
    add_text(s, "Полный цикл покупки · повторная оплата · возвраты · админка · поддержка · документация",
             Inches(0.7), Inches(6.85), Inches(11.9), Inches(0.3), size=13, color=LIME, bold=True)
    set_notes(s, "Результат — работающий магазин с личным кабинетом и админкой. Реализованы повторная оплата, возвраты, поддержка, журналы webhook и действий. Проект сопровождается полной документацией и диаграммами.")

    # 16. Prospects
    s = new_slide()
    add_title(s, "15 · Развитие", "Перспективы")
    items = [
        ("Эквайринг", "Реальный провайдер и фискализация"),
        ("Уведомления", "Email и Telegram"),
        ("Масштабирование", "PostgreSQL и очередь задач"),
        ("Безопасность", "2FA и роли оператора"),
        ("Инфраструктура", "CI/CD, мониторинг, контейнеры"),
        ("Маркетинг", "Купоны, лояльность, рекомендации"),
    ]
    for i, (title, body) in enumerate(items):
        x = Inches(0.7 + (i % 3) * 4.05)
        y = Inches(2.0 + (i // 3) * 2.25)
        add_rect(s, x, y, Inches(3.7), Inches(1.9), PANEL, LINE, radius=True)
        add_text(s, title, x + Inches(0.28), y + Inches(0.28), Inches(3.1), Inches(0.4),
                 size=18, color=LIME, bold=True)
        add_text(s, body, x + Inches(0.28), y + Inches(0.85), Inches(3.1), Inches(0.8),
                 size=14, color=MUTED)
    set_notes(s, "Дальнейшее развитие — реальный эквайринг, уведомления, PostgreSQL, очередь задач, двухфакторная аутентификация и CI/CD. Архитектура позволяет заменить провайдера и СУБД без переписывания бизнес-логики.")

    # 17. Thanks
    s = new_slide()
    add_rect(s, Inches(0), Inches(0), Inches(0.12), H, LIME)
    add_text(s, "СПАСИБО ЗА ВНИМАНИЕ", Inches(0.9), Inches(1.6), Inches(10), Inches(0.5),
             size=15, color=LIME, bold=True)
    add_text(s, "ZombieShop\n+ ZombiePay", Inches(0.9), Inches(2.1), Inches(8.0), Inches(2.4),
             size=54, color=TEXT, bold=True, spacing=1.05)
    add_text(s, "npm ci  →  npm run setup  →  npm start", Inches(0.9), Inches(4.7),
             Inches(8.0), Inches(0.4), size=18, color=LIME2, bold=True)
    add_text(s, "Вопросы?", Inches(0.9), Inches(5.5), Inches(3), Inches(0.6),
             size=22, color=MUTED, bold=True)
    add_image_fit(s, "public/images/mascot/zombie.png", Inches(9.4), Inches(1.0),
                  Inches(3.2), Inches(5.4), border=False)
    set_notes(s, "Спасибо за внимание. Проект запускается тремя командами, все тесты проходят. Готов ответить на вопросы по архитектуре, платежам, безопасности и тестированию.")

    for i, slide in enumerate(slides, start=1):
        add_footer(slide, i)

    prs.save(OUTPUT)
    print(f"OK {OUTPUT} {OUTPUT.stat().st_size} bytes, slides: {len(slides)}")


if __name__ == "__main__":
    build()
