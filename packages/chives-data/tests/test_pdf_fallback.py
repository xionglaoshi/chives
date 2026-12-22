"""Test both announcement entry points without any native PDF utility."""
import io
import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen.canvas import Canvas
from chives_data import announcement as ann


def document(blank=False):
    buf = io.BytesIO()
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    pdf = Canvas(buf)
    for label in ["第一章", "第二章"]:
        if not blank:
            pdf.setFont("STSong-Light", 11)
            pdf.drawString(30, 720, label + " 测试公司年度报告 2026 年度财务数据摘要  营业收入 123456 元")
        pdf.showPage()
    pdf.save()
    return buf.getvalue()


def test_no_native_reader(monkeypatch):
    monkeypatch.delenv(ann.PDFTOTEXT_ENV, raising=False)
    with patch.object(ann.shutil, "which", return_value=None):
        backend = ann.pdftotext_path()
        assert backend == ":pypdf:"
    data = document()
    root = Path(__file__).resolve().parents[3]
    preview = subprocess.run([sys.executable, "-B", str(root/"scripts/profile-excerpt.py"), "pdf"],
                             env=dict(os.environ, PATH="", PYTHONIOENCODING="utf8"), input=data,
                             capture_output=True, check=True)
    assert "第二章" in json.loads(preview.stdout)["text"]
    full = ann.extract_pdf_text(data, executable=backend)
    assert full.pages_total == 2 and full.pages_returned == [1,2]
    assert not full.truncated and full.text.count("\f") == 2
    assert "第一章" in full.text and "营业收入" in full.text
    part = ann.extract_pdf_text(data, executable=backend, start_page=2, layout=False)
    assert part.pages_returned == [2,2] and "第二章" in part.text and "第一章" not in part.text
    cut = ann.extract_pdf_text(data, executable=backend, max_chars=34)
    assert cut.truncated and cut.text == full.text[:34]
    for body, kwargs, code in [(data, {"start_page":3}, "invalid_argument"),
                               (document(True), {}, "no_text_layer"),
                               (b"%PDF-error", {}, "extraction_failed")]:
        with pytest.raises(ann.PdfExtractionError) as exc:
            ann.extract_pdf_text(body, executable=backend, **kwargs)
        assert exc.value.code == code
