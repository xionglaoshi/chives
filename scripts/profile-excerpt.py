"""Extract a bounded local preview. Nothing is persisted or transmitted."""
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

LIMIT = 12000


def external(name, args, max_bytes=100000):
    executable = shutil.which(name) or next((str(p) for root in ['/opt/homebrew/bin', '/usr/local/bin']
                                             if (p := Path(root, name)).is_file()), None)
    if not executable:
        raise ValueError('本机缺少 ' + name)
    with tempfile.TemporaryFile() as dest:
        subprocess.run([executable, *args], stdout=dest, stderr=subprocess.DEVNULL, check=True, timeout=18)
        dest.seek(0)
        raw=dest.read(max_bytes+1)
        if len(raw)>max_bytes and max_bytes>100000:
            raise ValueError('图片识别文字过长，请拆分后读取')
        return raw[:max_bytes].decode('utf-8', 'ignore')


def spreadsheet(rows,limit):
    lines=[]
    size=0
    for title,values in rows:
        lines.append(title)
        size+=len(title)+1
        for index,row in enumerate(values,1):
            if index>200000:
                raise ValueError('工作表太长，请分表后读取')
            line='\t'.join('' if v is None else str(v) for v in row).rstrip()
            if line:
                lines.append(line)
                size+=len(line)+1
            if size>limit:
                return '\n'.join(lines)
    return '\n'.join(lines)


def extract(kind, raw, limit=LIMIT):
    if kind in {'csv', 'tsv', 'txt', 'md', 'json'}:
        for encoding in (['utf-16'] if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else ['utf-8-sig', 'gb18030']):
            try:
                text = raw.decode(encoding)
                if '\x00' not in text:
                    return text
            except UnicodeError:
                pass
        raise ValueError('无法识别文本编码')
    if kind=='xls':
        import xlrd
        book=xlrd.open_workbook(file_contents=raw,on_demand=True)
        try:
            return spreadsheet(((s.name,(s.row_values(i) for i in range(s.nrows))) for s in book.sheets()),limit)
        finally:
            book.release_resources()
    if kind in {'xlsx', 'docx', 'pptx'}:
        with ZipFile(io.BytesIO(raw)) as archive:
            if sum(e.file_size for e in archive.infolist()) > 40_000_000:
                raise ValueError('解压后的文档过大')
            if kind=='pptx':
                slides=sorted((name for name in archive.namelist() if re.fullmatch(r'ppt/slides/slide[0-9]+\.xml',name)),
                              key=lambda name:int(name[16:-4]))
                ns='{http://schemas.openxmlformats.org/drawingml/2006/main}'
                blocks=[]
                for name in slides:
                    root=ET.fromstring(archive.read(name))
                    lines=[''.join(t.text or '' for t in p.iter(ns+'t')) for p in root.iter(ns+'p')]
                    if any(lines):
                        blocks.append(name.split('/')[-1]+'\n'+'\n'.join(lines))
                return '\n'.join(blocks)
            if kind == 'docx':
                root = ET.fromstring(archive.read('word/document.xml'))
                ns = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
                return '\n'.join(''.join(t.text or '' for t in p.iter(ns+'t')) for p in root.iter(ns+'p'))
        from openpyxl import load_workbook
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        try:
            return spreadsheet(((sheet.title,sheet.values) for sheet in workbook),limit)
        finally:
            workbook.close()
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp, 'input.'+kind)
        path.write_bytes(raw)
        if kind == 'pdf':
            if limit>LIMIT or not shutil.which('pdftotext'):
                from pypdf import PdfReader
                pieces = []
                length = 0
                for page in PdfReader(io.BytesIO(raw)).pages:
                    text = page.extract_text() + '\n'
                    pieces.append(text[:limit+1-length])
                    length += len(text)
                    if length > limit:
                        break
                return ''.join(pieces)
            return external('pdftotext', ['-layout', str(path), '-'])
        if kind in {'png','jpg','jpeg','webp','gif'}:
            from PIL import Image
            with Image.open(path) as img:
                if img.width*img.height > 30_000_000:
                    raise ValueError('图片分辨率过大')
                if getattr(img,'is_animated',False):
                    first=Path(tmp,'first.png')
                    img.convert('RGB').save(first)
                    path=first
            return external('tesseract', [str(path), 'stdout', '-l', 'chi_sim+eng'],max(100000,limit*4))
    raise ValueError('不支持此格式')


if __name__ == '__main__':
    try:
        document=len(sys.argv)==3
        cap=(20*1024*1024 if sys.argv[1] in {'txt','csv','tsv','json','md'} else 1_000_000) if document else LIMIT
        text=extract(sys.argv[1],sys.stdin.buffer.read((20 if document else 4)*1024*1024+1),cap)
        if not document:
            text=text.strip()
        if not text.strip():
            raise ValueError('没有提取到可读正文，扫描版 PDF 请将相关页导出为图片')
        if document:
            offset=max(0,int(sys.argv[2]))
            if len(text)>cap:
                raise ValueError('提取的文字超过一百万字，请拆分文件')
            print(json.dumps(dict(text=text[offset:offset+LIMIT],length=len(text),
                                  nextOffset=offset+LIMIT if offset+LIMIT<len(text) else None)))
        else:
            print(json.dumps({'text': text[:LIMIT], 'truncated': len(text)>LIMIT}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'error': str(exc) if isinstance(exc, ValueError) else '资料无法读取，请检查文件格式或重新导出'}))
