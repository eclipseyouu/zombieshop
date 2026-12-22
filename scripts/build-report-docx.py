import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "docs" / "report" / "report.md"
OUTPUT = ROOT / "docs" / "report" / "ZombieShop_Report.docx"
LIME = RGBColor(0x5B, 0x7F, 0x00)
DARK = RGBColor(0x1F, 0x24, 0x1C)
GRAY = RGBColor(0x55, 0x5B, 0x55)


def set_cell_shading(cell, color):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), color)
    tc_pr.append(shd)


def add_page_number(paragraph):
    run = paragraph.add_run()
    fld = OxmlElement("w:fldSimple")
    fld.set(qn("w:instr"), "PAGE")
    run._r.addnext(fld)


def add_toc(paragraph):
    run = paragraph.add_run()
    fld = OxmlElement("w:fldSimple")
    fld.set(qn("w:instr"), 'TOC \\o "1-3" \\h \\z \\u')
    placeholder = OxmlElement("w:r")
    text = OxmlElement("w:t")
    text.text = "Содержание будет обновлено при открытии документа (Ctrl+A, F9)."
    placeholder.append(text)
    fld.append(placeholder)
    run._r.addnext(fld)


def strip_inline(text):
    text = re.sub(r"!\[(.*?)\]\((.*?)\)", r"\1", text)
    text = re.sub(r"\[(.*?)\]\((.*?)\)", r"\1", text)
    text = text.replace("**", "").replace("__", "")
    text = text.replace("`", "")
    text = text.replace("*", "")
    return text.strip()


def add_rich_text(paragraph, text):
    tokens = re.split(r"(\*\*.*?\*\*|`.*?`)", text)
    for token in tokens:
        if not token:
            continue
        if token.startswith("**") and token.endswith("**"):
            run = paragraph.add_run(token[2:-2])
            run.bold = True
        elif token.startswith("`") and token.endswith("`"):
            run = paragraph.add_run(token[1:-1])
            run.font.name = "Consolas"
            run.font.size = Pt(10)
        else:
            cleaned = re.sub(r"\[(.*?)\]\((.*?)\)", r"\1", token)
            cleaned = cleaned.replace("*", "")
            paragraph.add_run(cleaned)


def add_paragraph(doc, text, style=None, align=None, first_indent=True):
    paragraph = doc.add_paragraph(style=style)
    if align is not None:
        paragraph.alignment = align
    if first_indent and style is None:
        paragraph.paragraph_format.first_line_indent = Cm(1.25)
    paragraph.paragraph_format.line_spacing = 1.5
    paragraph.paragraph_format.space_after = Pt(6)
    add_rich_text(paragraph, text)
    return paragraph


def add_table(doc, rows):
    header = [strip_inline(c) for c in rows[0]]
    body = rows[1:]
    table = doc.add_table(rows=1, cols=len(header))
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    hdr = table.rows[0].cells
    for i, value in enumerate(header):
        hdr[i].text = ""
        p = hdr[i].paragraphs[0]
        run = p.add_run(value)
        run.bold = True
        run.font.size = Pt(10)
        run.font.name = "Times New Roman"
        set_cell_shading(hdr[i], "DDE8C2")
    for row in body:
        cells = table.add_row().cells
        for i, value in enumerate(row[:len(header)]):
            cells[i].text = ""
            p = cells[i].paragraphs[0]
            run = p.add_run(strip_inline(value))
            run.font.size = Pt(10)
            run.font.name = "Times New Roman"
    doc.add_paragraph()
    return table


def add_code(doc, lines):
    for line in lines:
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Cm(0.8)
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 1.0
        run = p.add_run(line if line else " ")
        run.font.name = "Consolas"
        run.font.size = Pt(9)
        run.font.color.rgb = RGBColor(0x1B, 0x2A, 0x16)
        shading = OxmlElement("w:shd")
        shading.set(qn("w:val"), "clear")
        shading.set(qn("w:color"), "auto")
        shading.set(qn("w:fill"), "F2F5EC")
        p._p.get_or_add_pPr().append(shading)
    doc.add_paragraph()


def add_image(doc, alt, rel_path):
    path = (REPORT.parent / rel_path).resolve()
    if not path.exists():
        add_paragraph(doc, f"[Иллюстрация: {alt}]", align=WD_ALIGN_PARAGRAPH.CENTER)
        return
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run()
    run.add_picture(str(path), width=Inches(6.2))
    caption = doc.add_paragraph()
    caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap_run = caption.add_run(alt)
    cap_run.italic = True
    cap_run.font.size = Pt(11)
    cap_run.font.color.rgb = GRAY
    doc.add_paragraph()


def parse_rows(buffer):
    rows = []
    for line in buffer:
        if re.match(r"^\|[\s:|-]+\|$", line.strip()):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        rows.append(cells)
    return rows


def build():
    lines = REPORT.read_text(encoding="utf-8").splitlines()
    doc = Document()

    section = doc.sections[0]
    section.top_margin = Cm(2)
    section.bottom_margin = Cm(2)
    section.left_margin = Cm(2.5)
    section.right_margin = Cm(1.5)
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer_run = footer.add_run("ZombieShop — пояснительная записка · ")
    footer_run.font.size = Pt(9)
    footer_run.font.color.rgb = GRAY
    add_page_number(footer)

    normal = doc.styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(14)
    normal.font.color.rgb = DARK
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Times New Roman")

    for name, size in (("Heading 1", 16), ("Heading 2", 14), ("Heading 3", 13)):
        style = doc.styles[name]
        style.font.name = "Arial"
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = LIME
        style.paragraph_format.space_before = Pt(12)
        style.paragraph_format.space_after = Pt(8)

    title = doc.add_paragraph()
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.space_before = Pt(80)
    run = title.add_run("ПОЯСНИТЕЛЬНАЯ ЗАПИСКА")
    run.bold = True
    run.font.name = "Arial"
    run.font.size = Pt(24)
    run.font.color.rgb = DARK

    subtitle = doc.add_paragraph()
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    subtitle.paragraph_format.space_before = Pt(24)
    run = subtitle.add_run(
        "Разработка интернет-магазина цифровых товаров ZombieShop\n"
        "с интегрированным тестовым платёжным шлюзом ZombiePay"
    )
    run.bold = True
    run.font.name = "Arial"
    run.font.size = Pt(16)
    run.font.color.rgb = LIME

    doc.add_paragraph()
    for label in (
        "Выполнил(а): ______________________________",
        "Группа: ______________________________",
        "Руководитель: ______________________________",
        "Учебное заведение: ______________________________",
        "Город: ______________________________",
        "Год: 2026",
    ):
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        r = p.add_run(label)
        r.font.size = Pt(13)
        r.font.color.rgb = DARK

    doc.add_page_break()

    toc_heading = doc.add_heading("СОДЕРЖАНИЕ", level=1)
    toc_heading.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_toc(doc.add_paragraph())
    doc.add_page_break()

    in_code = False
    code_buffer = []
    table_buffer = []
    skip_toc = False
    first_section = True

    def flush_table():
        nonlocal table_buffer
        if table_buffer:
            rows = parse_rows(table_buffer)
            if rows:
                add_table(doc, rows)
            table_buffer = []

    for raw in lines:
        line = raw.rstrip()
        if line.strip().startswith("```"):
            if in_code:
                add_code(doc, code_buffer)
                code_buffer = []
                in_code = False
            else:
                flush_table()
                in_code = True
            continue
        if in_code:
            code_buffer.append(line)
            continue

        if line.startswith("|"):
            table_buffer.append(line)
            continue
        else:
            flush_table()

        if not line.strip():
            continue
        if line.strip() == "---":
            continue

        heading = re.match(r"^(#{1,4})\s+(.*)$", line)
        if heading:
            level = len(heading.group(1))
            text = strip_inline(heading.group(2))
            if level == 2 and text.lower().startswith("содержание"):
                skip_toc = True
                continue
            if skip_toc:
                if level == 2:
                    skip_toc = False
                else:
                    continue
            if level == 2:
                if not first_section:
                    doc.add_page_break()
                first_section = False
                doc.add_heading(text, level=1)
            elif level == 3:
                doc.add_heading(text, level=2)
            elif level == 4:
                doc.add_heading(text, level=3)
            continue

        if skip_toc:
            continue

        image = re.match(r"^!\[(.*?)\]\((.*?)\)$", line.strip())
        if image:
            add_image(doc, image.group(1), image.group(2))
            continue

        if line.startswith(">"):
            continue

        if re.match(r"^\s*[-*]\s+", line):
            text = re.sub(r"^\s*[-*]\s+", "", line)
            add_paragraph(doc, text, style="List Bullet", first_indent=False)
            continue
        if re.match(r"^\s*\d+\.\s+", line):
            text = re.sub(r"^\s*\d+\.\s+", "", line)
            add_paragraph(doc, text, style="List Number", first_indent=False)
            continue

        add_paragraph(doc, line)

    flush_table()
    doc.save(OUTPUT)
    print(f"OK {OUTPUT} {OUTPUT.stat().st_size} bytes")


if __name__ == "__main__":
    build()
