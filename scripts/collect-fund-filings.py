"""Capture and verify public financial disclosure pages as seen by this device."""
import argparse
import hashlib
import json
import re
import time
from datetime import date, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from fund_earnings import CHINA, FILING_SOURCE

PAGE_SIZE = 100


def fetch(begin, end, index, *, all_announcements=False):
    parameters = urlencode(dict(sr="-1", page_size=PAGE_SIZE, page_index=index, ann_type="A",
                                client_source="web", f_node="0" if all_announcements else "1",
                                begin_time=begin, end_time=end))
    request = Request(f"{FILING_SOURCE}?{parameters}", headers={"User-Agent": "Mozilla/5.0",
                    "Referer": "https://data.eastmoney.com/"})
    with urlopen(request, timeout=20) as response:
        return response.read()


def snapshot(root, begin, end, *, all_announcements=False):
    root.mkdir(parents=True, exist_ok=True)
    for attempt in range(3):
        try:
            with TemporaryDirectory(dir=root, prefix=".filings-") as temporary:
                stage = Path(temporary) / "snapshot"
                stage.mkdir()
                pages, seen, total = [], set(), None
                for index in range(1, 501):
                    raw = fetch(begin, end, index, all_announcements=all_announcements)
                    data = json.loads(raw)["data"]
                    expected, items = data["total_hits"], data["list"]
                    if total is None:
                        total = expected
                    identifiers = {item.get("art_code") for item in items}
                    if (expected != total or len(identifiers) != len(items) or seen & identifiers
                            or not all(isinstance(identity, str) and re.fullmatch(r"AN\d{18}", identity)
                                       for identity in identifiers)):
                        raise ValueError("公告列表变动，重新拉取")
                    seen.update(identifiers)
                    filename = f"page-{index:03}.json"
                    (stage / filename).write_bytes(raw)
                    pages.append({"file": filename, "sha256": hashlib.sha256(raw).hexdigest()})
                    if len(seen) == total:
                        break
                    if not items:
                        raise ValueError("公告分页提前结束")
                if len(seen) != total:
                    raise ValueError("公告采集缺页")
                captured = datetime.now(CHINA)
                receipt = dict(version=1,source=FILING_SOURCE,capturedAt=captured.isoformat(),
                               feed="all" if all_announcements else "financial",
                               begin=begin.isoformat(),end=end.isoformat(),rows=total,pages=pages)
                (stage / "manifest.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
                target = root / captured.strftime("%Y-%m-%d_%H%M%S_%f")
                stage.rename(target)
                print(f"{target} {total} 条公告")
                return
        except (KeyError, OSError, TypeError, ValueError):
            if attempt == 2:
                raise
            time.sleep(attempt + 1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--begin", type=date.fromisoformat, required=True)
    parser.add_argument("--end", type=date.fromisoformat, required=True)
    parser.add_argument("--all-announcements", action="store_true", help="历史研究采集全类别公告")
    args = parser.parse_args()
    if not 0 <= (args.end-args.begin).days <= 10:
        parser.error("一次公告快照最多覆盖 11 个自然日")
    snapshot(args.output, args.begin, args.end, all_announcements=args.all_announcements)
