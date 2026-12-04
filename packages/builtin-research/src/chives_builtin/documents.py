"""Create downloadable research deliverables in the calling specialist's workspace."""
from html import escape
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Literal
from uuid import uuid4
import re

from pydantic import BaseModel, Field

Format = Literal["docx", "pptx", "xlsx", "pdf", "html"]


class Section(BaseModel):
    heading: str = Field(min_length=1, max_length=150)
    text: str = Field(default="", max_length=8000)
    columns: list[str] = Field(default_factory=list, max_length=24)
    rows: list[list[str | int | float]] = Field(default_factory=list, max_length=500)


def create_document(workspace: Path, title: str, format: Format, sections: list[Section]) -> str:
    if not 1 <= len(sections) <= 80 or not 1 <= len(title.strip()) <= 140:
        raise ValueError("请输入标题及 1 至 80 节内容")
    if sum(len(s.model_dump_json()) for s in sections) > 500000:
        raise ValueError("文件内容超过上限")
    if any(len(row) != len(s.columns) for s in sections for row in s.rows):
        raise ValueError("每行数据应与表头列数一致")
    directory = workspace / "reports"
    if directory.resolve() != directory:
        raise ValueError("交付目录无效")
    directory.mkdir(parents=True, exist_ok=True)
    name = re.sub(r"[^\w-]", "_", title.strip())[:60] + "-" + uuid4().hex[:10] + "." + format
    with NamedTemporaryFile(dir=directory, prefix=".report-", delete=False) as temp:
        staging = Path(temp.name)
    try:
        WRITERS[format](staging, title, sections)
        staging.replace(directory / name)
    finally:
        staging.unlink(missing_ok=True)
    return "reports/" + name


def word(path, title, sections):
    from docx import Document
    doc = Document()
    doc.add_heading(title, 0)
    for s in sections:
        doc.add_heading(s.heading, 1)
        if s.text:
            doc.add_paragraph(s.text)
        if s.columns:
            table = doc.add_table(rows=0, cols=len(s.columns))
            table.style = "Table Grid"
            for row in [s.columns, *s.rows]:
                for cell, value in zip(table.add_row().cells, row):
                    cell.text = str(value)
    doc.save(path)


def sheet(path, title, sections):
    from openpyxl import Workbook
    from openpyxl.styles import Font
    book = Workbook()
    book.remove(book.active)
    for i, s in enumerate(sections, 1):
        label = re.sub(r"[\\/*?:\[\]]", " ", s.heading)
        ws = book.create_sheet(f"{i} {label}"[:31])
        ws.append([s.heading])
        if s.text:
            ws.append([s.text])
        if s.columns:
            ws.append(s.columns)
            ws.freeze_panes = f"A{ws.max_row + 1}"
            for cell in ws[ws.max_row]:
                cell.font = Font(bold=True)
        for row in s.rows:
            ws.append(row)
        for row in ws:
            for cell in row:
                if isinstance(cell.value, str):
                    cell.data_type = "s"
    book.properties.title = title
    book.save(path)


def slides(path, title, sections):
    from pptx import Presentation
    from pptx.util import Inches, Pt
    deck = Presentation()
    cover = deck.slides.add_slide(deck.slide_layouts[0])
    cover.shapes.title.text = title
    for s in sections:
        paragraphs = [s.text[i:i+320] for i in range(0, len(s.text), 320)]
        for part in paragraphs or ([] if s.columns else [""]):
            slide = deck.slides.add_slide(deck.slide_layouts[1])
            slide.shapes.title.text = s.heading
            body = slide.placeholders[1].text_frame
            body.text = part
            for p in body.paragraphs:
                p.font.size = Pt(18)
        if s.columns:
            # Paginate both axes, retaining the first column as a row label.
            for col in range(1, max(2, len(s.columns)), 5):
                indices = [0, *range(col, min(col + 5, len(s.columns)))]
                for offset in range(0, max(1, len(s.rows)), 8):
                    data = [s.columns, *s.rows[offset:offset+8]]
                    slide = deck.slides.add_slide(deck.slide_layouts[5])
                    slide.shapes.title.text = s.heading
                    table = slide.shapes.add_table(len(data),len(indices), Inches(.45), Inches(1.6),
                                                   Inches(9.1), Inches(.55*len(data))).table
                    for i, row in enumerate(data):
                        for j, idx in enumerate(indices):
                            cell = table.cell(i, j)
                            cell.text = str(row[idx])
                            for p in cell.text_frame.paragraphs:
                                p.font.size = Pt(14)
    deck.save(path)


def pdf(path, title, sections):
    from reportlab.lib import colors
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, LongTable, TableStyle
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    doc = SimpleDocTemplate(str(path), title=title)
    def para(value, size=11):
        style = ParagraphStyle("Chinese", fontName="STSong-Light", wordWrap="CJK",
                               fontSize=size, leading=size*1.5, spaceAfter=5)
        return Paragraph(escape(str(value)).replace("\n", "<br/>"), style)
    content = [para(title, 20)]
    for s in sections:
        content.extend([para(s.heading, 15), para(s.text)])
        if s.columns:
            for col in range(1, max(2, len(s.columns)), 5):
                indices = [0, *range(col, min(col+5,len(s.columns)))]
                data = [[para(row[i], 9) for i in indices] for row in [s.columns, *s.rows]]
                table = LongTable(data, colWidths=[doc.width/len(indices)]*len(indices), repeatRows=1, splitInRow=1)
                table.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),colors.HexColor("#E6EFEC")),
                                           ("VALIGN",(0,0),(-1,-1),"TOP")]))
                content.append(table)
    doc.build(content)


def dashboard(path, title, sections):
    def table(s):
        if not s.columns:
            return ""
        head = "".join("<th>"+escape(x)+"</th>" for x in s.columns)
        body = "".join("<tr>"+"".join("<td>"+escape(str(x))+"</td>" for x in row)+"</tr>" for row in s.rows)
        return "<div><table><thead><tr>"+head+"</tr></thead><tbody>"+body+"</tbody></table></div>"
    blocks = "".join(f"<section><h2>{escape(s.heading)}</h2><p>{escape(s.text)}</p>{table(s)}</section>" for s in sections)
    html = ('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            '<title>'+escape(title)+'</title><style>body{max-width:72rem;margin:auto;padding:2rem;font:16px/1.6 system-ui}'
            'section{border-top:1px solid #ccc;margin-top:1.5rem}section div{overflow:auto}th,td{padding:.4em;text-align:left}'
            'p{white-space:pre-wrap}thead{background:#e6efec}</style><main><h1>'+escape(title)+'</h1>'
            '<label>筛选内容 <input type="search" id="filter"></label>'+blocks+'</main>'
            '<script>document.querySelector("input").oninput=e=>{for(const s of document.querySelectorAll("section"))'
            's.hidden=!s.textContent.toLowerCase().includes(e.target.value.toLowerCase())}</script></html>')
    path.write_text(html, encoding="utf-8")


WRITERS = {"docx": word, "xlsx": sheet, "pptx": slides, "pdf": pdf, "html": dashboard}
