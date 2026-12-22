"""Bounded PDF worker for hosts without Poppler. Output is UTF-8 JSON only."""
import json
import sys
from pypdf import PdfReader


def read(path, first, last, layout, limit):
    with open(path, "rb") as source:
        reader = PdfReader(source)
        total = len(reader.pages)
        if not last:
            last = total
        if not 1 <= first <= last <= total:
            return {"total": total, "range_error": True}
        parts = []
        used = 0
        for index in range(first - 1, last):
            page = reader.pages[index]
            if layout:
                try:
                    text = page.extract_text(extraction_mode="layout")
                except (ValueError, IndexError, KeyError, ZeroDivisionError):
                    text = ""
                if not text.strip():
                    text = page.extract_text()
            else:
                text = page.extract_text()
            block = text.replace("\f", "\n") + "\f"
            parts.append(block[:limit + 1 - used])
            used += len(block)
            if used > limit:
                break
        return {"total":total, "text":"".join(parts)}


if __name__ == "__main__":
    path, first, last, layout, limit = sys.argv[1:]
    result = read(path, int(first), int(last), int(layout), int(limit))
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf8", errors="replace"))
