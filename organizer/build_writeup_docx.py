"""Build the organizer Word write-up from WRITEUP.md.

Run with the Codex bundled Python runtime (python-docx required). The Markdown
file remains the source of truth so regenerated flags can be documented there
before producing a new Word copy.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


HERE = Path(__file__).resolve().parent
SOURCE = HERE / "WRITEUP.md"
TARGET = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE / "WRITEUP.docx"
INLINE = re.compile(r"\[([^\]]+)\]\(([^)]+)\)|\*\*(.+?)\*\*|`([^`]+)`")
LIST_ITEM = re.compile(r"^(\d+)\.\s+(.*)$")


def set_style_font(style, size: float, *, bold: bool = False) -> None:
    style.font.name = "Times New Roman"
    style.font.size = Pt(size)
    style.font.bold = bold
    style.font.color.rgb = RGBColor(0x1F, 0x25, 0x2B)
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.rFonts
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    rfonts.set(qn("w:eastAsia"), "Malgun Gothic")


def run_font(run, size: float, *, code: bool = False) -> None:
    run.font.name = "Consolas" if code else "Times New Roman"
    run.font.size = Pt(size)
    rpr = run._r.get_or_add_rPr()
    rfonts = rpr.rFonts
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    rfonts.set(qn("w:eastAsia"), "Malgun Gothic")


def add_link(paragraph, label: str, target: str, size: float) -> None:
    # Relative links remain relative to the generated document's folder.
    relation = paragraph.part.relate_to(target, RT.HYPERLINK, is_external=True)
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), relation)
    run = OxmlElement("w:r")
    properties = OxmlElement("w:rPr")
    fonts = OxmlElement("w:rFonts")
    fonts.set(qn("w:ascii"), "Times New Roman")
    fonts.set(qn("w:hAnsi"), "Times New Roman")
    fonts.set(qn("w:eastAsia"), "Malgun Gothic")
    properties.append(fonts)
    color = OxmlElement("w:color")
    color.set(qn("w:val"), "174A72")
    properties.append(color)
    underline = OxmlElement("w:u")
    underline.set(qn("w:val"), "single")
    properties.append(underline)
    sz = OxmlElement("w:sz")
    sz.set(qn("w:val"), str(round(size * 2)))
    properties.append(sz)
    run.append(properties)
    text = OxmlElement("w:t")
    text.text = label.replace("`", "")
    run.append(text)
    link.append(run)
    paragraph._p.append(link)


def add_inline(paragraph, content: str, *, size: float = 11.2, bold: bool = False) -> None:
    position = 0
    for match in INLINE.finditer(content):
        if match.start() > position:
            run = paragraph.add_run(content[position : match.start()])
            if bold:
                run.bold = True
            run_font(run, size)
        if match.group(1) is not None:
            add_link(paragraph, match.group(1), match.group(2), size)
        elif match.group(3) is not None:
            add_inline(paragraph, match.group(3), size=size, bold=True)
        else:
            run = paragraph.add_run(match.group(4))
            if bold:
                run.bold = True
            run.font.color.rgb = RGBColor(0x2E, 0x3E, 0x4B)
            run_font(run, max(9, size - 1), code=True)
        position = match.end()
    if position < len(content):
        run = paragraph.add_run(content[position:])
        if bold:
            run.bold = True
        run_font(run, size)


def cell_fill(cell, color: str) -> None:
    tcpr = cell._tc.get_or_add_tcPr()
    shading = tcpr.find(qn("w:shd"))
    if shading is None:
        shading = OxmlElement("w:shd")
        tcpr.append(shading)
    shading.set(qn("w:fill"), color)


def table_format(table, widths: list[float]) -> None:
    table.autofit = False
    for column, width in zip(table.columns, widths):
        column.width = Inches(width)
    tblpr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        line = OxmlElement(f"w:{side}")
        line.set(qn("w:val"), "single")
        line.set(qn("w:sz"), "4")
        line.set(qn("w:color"), "D9DDE1")
        borders.append(line)
    tblpr.append(borders)
    for row_index, row in enumerate(table.rows):
        for column_index, cell in enumerate(row.cells):
            cell.width = Inches(widths[column_index])
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER if row_index == 0 else WD_CELL_VERTICAL_ALIGNMENT.TOP
            cell_fill(cell, "233A50" if row_index == 0 else ("F2F5F7" if row_index % 2 == 0 else "FFFFFF"))
            tcpr = cell._tc.get_or_add_tcPr()
            margins = OxmlElement("w:tcMar")
            for side, value in (("top", 100), ("bottom", 100), ("left", 110), ("right", 110)):
                edge = OxmlElement(f"w:{side}")
                edge.set(qn("w:w"), str(value))
                edge.set(qn("w:type"), "dxa")
                margins.append(edge)
            tcpr.append(margins)
            for paragraph in cell.paragraphs:
                paragraph.paragraph_format.space_after = Pt(0)
                paragraph.paragraph_format.line_spacing = 1.08
                for run in paragraph.runs:
                    run_font(run, 9.5 if column_index == 1 and len(cell.text) > 35 else 10.5,
                             code=column_index == 1 and "OOPS{" in cell.text)
                    if row_index == 0:
                        run.bold = True
                        run.font.color.rgb = RGBColor(255, 255, 255)
        if row_index == 0:
            trpr = row._tr.get_or_add_trPr()
            repeat = OxmlElement("w:tblHeader")
            repeat.set(qn("w:val"), "true")
            trpr.append(repeat)


def add_table(document, lines: list[str]) -> None:
    rows = [[part.strip() for part in line.strip().strip("|").split("|")] for line in lines]
    rows = [row for row in rows if not all(re.fullmatch(r":?-{3,}:?", part) for part in row)]
    cols = len(rows[0])
    table = document.add_table(rows=len(rows), cols=cols)
    for ri, row in enumerate(rows):
        for ci, value in enumerate(row):
            paragraph = table.cell(ri, ci).paragraphs[0]
            add_inline(paragraph, value, size=10.5)
    if cols == 3:
        widths = [0.8, 2.4, 3.3]
    elif rows[0][0] == "단계":
        widths = [1.55, 4.95]
    else:
        widths = [1.95, 4.55]
    table_format(table, widths)
    after = document.add_paragraph()
    after.paragraph_format.space_after = Pt(2)


def add_code(document, language: str, code: str) -> None:
    captions = {
        "http": "HTTP 요청 예시",
        "text": "경로·SQL 문자열 예시",
        "javascript": "브라우저 콘솔 예시",
        "html": "HTML 입력 예시",
        "python": "VDI 추출 예시",
        "sh": "Sleuth Kit 복구 확인 예시",
    }
    if language in captions:
        caption = document.add_paragraph()
        caption.paragraph_format.space_before = Pt(3)
        caption.paragraph_format.space_after = Pt(2)
        caption.paragraph_format.keep_with_next = True
        label = caption.add_run(captions[language])
        label.bold = True
        run_font(label, 9.5)
    if language == "html" and code.startswith("<details open ontoggle="):
        # An HTML attribute may contain line breaks. These break only at safe
        # JavaScript token boundaries so the copied payload still works.
        code = code.replace(").then(", ")\n  .then(")
        code = code.replace(",headers:", ",\n    headers:")
        code = code.replace(",body:", ",\n    body:")
    paragraph = document.add_paragraph(style="Code")
    paragraph.paragraph_format.left_indent = Inches(0.12)
    paragraph.paragraph_format.right_indent = Inches(0.08)
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(8)
    paragraph.paragraph_format.line_spacing = 1.0
    paragraph.paragraph_format.keep_together = True
    ppr = paragraph._p.get_or_add_pPr()
    shading = OxmlElement("w:shd")
    shading.set(qn("w:fill"), "F1F3F5")
    ppr.append(shading)
    run = paragraph.add_run(code)
    run_font(run, 8.2, code=True)
    no_proof = OxmlElement("w:noProof")
    run._r.get_or_add_rPr().append(no_proof)


def build() -> None:
    document = Document()
    section = document.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(0.78)
    section.bottom_margin = Inches(0.74)
    section.left_margin = Inches(1)
    section.right_margin = Inches(1)

    set_style_font(document.styles["Normal"], 11.2)
    document.styles["Normal"].paragraph_format.line_spacing = 1.08
    document.styles["Normal"].paragraph_format.space_after = Pt(3)
    for name, size, before, after in (("Title", 18, 0, 10),
                                      ("Heading 1", 15, 14, 6),
                                      ("Heading 2", 12.5, 10, 5)):
        style = document.styles[name]
        set_style_font(style, size, bold=True)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True
    title_style = document.styles["Title"]
    for border in title_style.element.xpath("./w:pPr/w:pBdr/w:bottom"):
        border.set(qn("w:val"), "nil")
    set_style_font(document.styles["List Number"], 11.2)
    document.styles["List Number"].paragraph_format.line_spacing = 1.08
    document.styles["List Number"].paragraph_format.space_after = Pt(3)
    if "Code" not in document.styles:
        from docx.enum.style import WD_STYLE_TYPE
        document.styles.add_style("Code", WD_STYLE_TYPE.PARAGRAPH)
    set_style_font(document.styles["Code"], 8.2)

    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.LEFT
    footer.paragraph_format.space_before = Pt(6)
    left = footer.add_run("ØOPS CTF 운영자 전용")
    run_font(left, 9)
    tab = OxmlElement("w:ptab")
    for key, value in (("alignment", "right"), ("relativeTo", "margin"), ("leader", "none")):
        tab.set(qn("w:" + key), value)
    footer.add_run()._r.append(tab)
    page = OxmlElement("w:fldSimple")
    page.set(qn("w:instr"), "PAGE")
    footer._p.append(page)

    lines = SOURCE.read_text(encoding="utf-8").splitlines()
    index = 0
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not stripped:
            index += 1
            continue
        if stripped.startswith("```"):
            language = stripped[3:]
            block = []
            index += 1
            while index < len(lines) and not lines[index].strip().startswith("```"):
                block.append(lines[index].lstrip() if line.startswith("   ") else lines[index])
                index += 1
            add_code(document, language, "\n".join(block))
            index += 1
            continue
        if line.startswith("| "):
            rows = []
            while index < len(lines) and lines[index].startswith("| "):
                rows.append(lines[index])
                index += 1
            add_table(document, rows)
            continue
        if stripped.startswith("### "):
            add_inline(document.add_paragraph(style="Heading 2"), stripped[4:], size=12.5)
            index += 1
            continue
        if stripped.startswith("## "):
            add_inline(document.add_paragraph(style="Heading 1"), stripped[3:], size=15)
            index += 1
            continue
        if stripped.startswith("# "):
            add_inline(document.add_paragraph(style="Title"), stripped[2:], size=18)
            index += 1
            continue
        numbered = LIST_ITEM.match(stripped)
        if numbered:
            paragraph = document.add_paragraph(style="List Number")
            add_inline(paragraph, numbered.group(2))
            index += 1
            continue
        paragraph = document.add_paragraph()
        if stripped.startswith("기술 근거:"):
            paragraph.paragraph_format.space_before = Pt(2)
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = 1.0
            add_inline(paragraph, stripped, size=9.5)
        else:
            add_inline(paragraph, stripped)
        index += 1

    document.core_properties.title = "ØOPS 입단 CTF 운영자용 write-up"
    document.core_properties.subject = "웹 취약점과 ROOT 포렌식 풀이"
    document.core_properties.author = "ØOPS"
    document.save(TARGET)
    print(TARGET)


if __name__ == "__main__":
    build()
