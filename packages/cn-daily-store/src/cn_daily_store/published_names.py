"""Research evidence for dated A-share names from archived published records."""

from __future__ import annotations

import base64
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import unicodedata
import xml.etree.ElementTree as ET
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from html.parser import HTMLParser
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode, urljoin

from .db import EXCHANGE_SNAPSHOT_SOURCE, SHANGHAI, names_on
from .http import HttpClient
from .limits import is_st_name
from .session_status import status_on
from .sources import board_for_digits

SOURCE_URL = re.compile(r"https://static-web\.stcn\.com/upload/[0-9]{4}/[0-9]{4}/[0-9]{2}/[0-9a-f]+\.pdf")
MARGIN_PAGE = "https://www.sse.com.cn/market/othersdata/margin/detail/index.shtml"
MARGIN_API = "https://query.sse.com.cn/marketdata/tradedata/queryMargin.do"
MARGIN_PAGE_SIZE = 2000
COLLATERAL_URL = re.compile(r"https://www\.chinalions\.(?:cn|net)/main/a/([0-9]{8})/[0-9]+\.shtml")
HONGTA_NOTICE_URL = re.compile(
    r"https://www\.hongtastock\.com/htyw/xyyw/rzrjggxx/kcdbzjzqxx/([0-9]{6})/([0-9]{8})_[0-9]+\.html"
)
HONGTA_PDF_URL = re.compile(
    r"https://www\.hongtastock\.com/file/htzq/htzq/file/([0-9]{8})/[0-9]+\.pdf"
)
HONGTA_ROW = re.compile(r"\s*(沪A|深A)\s+([0-9]{6})\s+(.+?)\s+(?:[01](?:\.[0-9]+)?|-)\s*")
MAX_PDF_BYTES = 5 * 1024 * 1024
PRICE = re.compile(r"[0-9]+\.[0-9]{2}")
NUMBER = re.compile(r"[0-9]+(?:\.[0-9]*)?")
NAME_PART = re.compile(r"[* A-Za-z0-9\u3400-\u9fff·-]+")
LETTER = re.compile(r"[\u3400-\u9fff]")
DIGIT = re.compile(r"[0-9]")
Word = tuple[float, float, float, str]


def _exchange(digits: str) -> str | None:
    if not re.fullmatch(r"[0-9]{6}", digits):
        return None
    board = board_for_digits(digits)
    if board:
        return "SH" if board in ("sh_main", "star") else "SZ"
    return None


def _codes(words: list[Word]) -> list[Word]:
    """Reassemble fixed-width digit runs that Poppler splits in the ChiNext table."""
    baselines: dict[float, list[Word]] = defaultdict(list)
    for word in words:
        baselines[round(word[1], 3)].append(word)
    candidates = []
    for line in baselines.values():
        line.sort()
        for i, (x, y, right, text) in enumerate(line):
            if _exchange(text):
                candidates.append((x, y, right, text))
                continue
            if not DIGIT.fullmatch(text) or i + 6 > len(line):
                continue
            parts = line[i:i + 6]
            token = "".join(w[3] for w in parts)
            if (all(DIGIT.fullmatch(w[3]) for w in parts) and _exchange(token)
                and all(1.4 < r[0] - l[0] < 2.2 for l, r in zip(parts, parts[1:]))
                and (not i or not DIGIT.fullmatch(line[i - 1][3]) or x - line[i - 1][0] >= 2.2)):
                candidates.append((x, y, parts[-1][2], token))
    return candidates


def read_table(layout: bytes, session: date) -> tuple[dict[str, tuple[str, Decimal]], set[str]]:
    root = ET.fromstring(layout)
    words = [(float(node.attrib["xMin"]), float(node.attrib["yMin"]), float(node.attrib["xMax"]),
              unicodedata.normalize("NFKC", node.text))
             for node in root.iter() if node.tag.endswith("}word") and node.text]
    header = "".join(word[3] for word in sorted(words) if word[1] < 95)
    if f"{session.year}年{session.month}月{session.day}日" not in header:
        raise ValueError("报纸行情版头的日期与指定交易日不同")
    candidates = _codes(words)
    columns = Counter((_exchange(word), round(x, 1)) for x, _, _, word in candidates)
    rows: dict[str, set[tuple[str, Decimal]]] = defaultdict(set)
    words.sort(key=lambda word: word[1])
    y_values = [word[1] for word in words]
    for x, y, right, digits in candidates:
        exchange = _exchange(digits)
        if columns[(exchange, round(x, 1))] < 7:
            continue
        band = words[bisect_left(y_values, y - .4):bisect_right(y_values, y + 2.2)]
        following = sorted(word for word in band if right - .2 <= word[0] < right + 37)
        parts = []
        for index, (left, baseline, _, cell) in enumerate(following):
            if parts and abs(y - baseline) < .06 and NUMBER.fullmatch(cell):
                price = cell
                for suffix in following[index + 1:]:
                    if PRICE.fullmatch(price) or abs(suffix[1] - baseline) >= .06 or suffix[0] - left >= 9:
                        break
                    if not NUMBER.fullmatch(suffix[3]):
                        break
                    price += suffix[3]
                name = "".join(parts).replace(" ", "")
                if PRICE.fullmatch(price) and LETTER.search(name) and len(name) <= 12 and Decimal(price) > 0:
                    rows[f"{digits}.{exchange}"].add((name, Decimal(price)))
                break
            if not NAME_PART.fullmatch(cell):
                break
            parts.append(cell)
    return ({code: next(iter(values)) for code, values in rows.items() if len(values) == 1},
            {code for code, values in rows.items() if len(values) > 1})


def import_published_names(conn: sqlite3.Connection, archive: Path, pdf: Path, url: str, session: date) -> dict:
    if not SOURCE_URL.fullmatch(url):
        raise ValueError("请使用证券时报电子版原始 PDF 地址")
    now = datetime.now(SHANGHAI)
    day = session.isoformat()
    if session >= now.date() or not conn.execute("SELECT 1 FROM calendar WHERE date=?", (day,)).fetchone():
        raise ValueError("须指定已入库的历史交易日")
    status = status_on(conn, day, as_of=now)
    if not status:
        raise ValueError("导入前须取得该交易日的独立 BaoStock 状态")
    if pdf.stat().st_size > MAX_PDF_BYTES:
        raise ValueError("报纸 PDF 超出文件大小范围")
    body = pdf.read_bytes()
    if not body.startswith(b"%PDF-"):
        raise ValueError("报纸文件必须是 PDF")
    executable = shutil.which("pdftotext")
    if not executable:
        raise ValueError("未找到 pdftotext，无法读取报纸行情表")
    layout = subprocess.run([executable, "-bbox", "-", "-"], input=body, check=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30).stdout
    parsed, conflicts = read_table(layout, session)
    matched = {}
    compared = 0
    for code, close, volume in conn.execute("SELECT code,close,volume FROM bars WHERE date=? AND volume>0", (day,)):
        row, state = parsed.get(code), status.rows.get(code)
        if row is None or state is None:
            continue
        compared += 1
        name, quote = row
        if quote == Decimal(str(close)) and state.agrees_with_bar(close, volume) and state.st == is_st_name(name):
            matched[code] = (name, str(quote))
    if compared < 100 or len(matched) / compared < .95:
        raise ValueError("报纸证券代码、收盘价与独立交易状态交叉校验不足")
    digest, stamp, added = _archive_names(conn, archive, body, "pdf", day, now, url, status.sha256, matched)
    return {"day": day, "sha256": digest, "source": url, "observedAt": stamp, "statusSha256": status.sha256,
            "parsed": len(parsed), "compared": compared, "matched": len(matched), "conflicts": len(conflicts),
            "added": added}


def capture_margin_names(conn: sqlite3.Connection, archive: Path, client: HttpClient, session: date) -> dict:
    now = datetime.now(SHANGHAI)
    day = session.isoformat()
    if session >= now.date() or not conn.execute("SELECT 1 FROM calendar WHERE date=?", (day,)).fetchone():
        raise ValueError("须指定已入库的历史交易日")
    status = status_on(conn, day, as_of=now)
    if not status:
        raise ValueError("采集前须取得该交易日的独立 BaoStock 状态")
    trading_date = session.strftime("%Y%m%d")
    records, pages = _margin_pages(client, trading_date)
    matched = {}
    for code, close, volume in conn.execute("SELECT code,close,volume FROM bars WHERE date=? AND volume>0", (day,)):
        if code not in records or code not in status.rows:
            continue
        name, state = records[code], status.rows[code]
        if state.agrees_with_bar(close, volume) and state.st == is_st_name(name):
            matched[code] = (name, str(close))
    if len(matched) < 100:
        raise ValueError("上交所融资融券简称与独立交易状态交叉校验不足")
    url = f"{MARGIN_PAGE}?marginDate={trading_date}"
    payload = json.dumps({"session": day, "pages": pages}, ensure_ascii=False, sort_keys=True).encode()
    digest, stamp, added = _archive_names(conn, archive, payload, "json", day, datetime.now(SHANGHAI),
                                          url, status.sha256, matched)
    return {"day": day, "sha256": digest, "source": url, "observedAt": stamp, "statusSha256": status.sha256,
            "pages": len(pages), "parsed": len(records), "matched": len(matched), "added": added}


def _margin_pages(client: HttpClient, session: str) -> tuple[dict[str, str], list[dict]]:
    records, pages, seen = {}, [], set()
    page, expected = 1, None
    while True:
        params = {"isPagination": "true", "tabType": "mxtype", "detailsDate": session, "stockCode": "",
                  "beginDate": "", "endDate": "", "pageHelp.pageSize": MARGIN_PAGE_SIZE, "pageHelp.pageNo": page,
                  "pageHelp.beginPage": page, "pageHelp.endPage": page, "pageHelp.cacheSize": 1}
        url = MARGIN_API + "?" + urlencode(params)
        raw = client.get_text(url, headers={"Referer": MARGIN_PAGE})
        body = json.loads(raw)
        meta, rows = body.get("pageHelp"), body.get("result")
        if (body.get("detailsDate") != session or body.get("tabType") != "mxtype" or body.get("actionErrors")
                or body.get("fieldErrors") or not isinstance(meta, dict) or not isinstance(rows, list)):
            raise ValueError("上交所融资融券明细的日期或结构不符")
        total = meta.get("total")
        if (type(total) is not int or not 0 < total <= 10_000 or (expected is not None and total != expected)
                or meta.get("pageNo") != page or meta.get("pageSize") != MARGIN_PAGE_SIZE
                or len(rows) != min(MARGIN_PAGE_SIZE, total - len(seen))):
            raise ValueError("上交所融资融券明细分页不完整")
        expected = total
        for row in rows:
            digits = row.get("stockCode")
            if (row.get("opDate") != session or not isinstance(digits, str)
                    or not re.fullmatch(r"[0-9]{6}", digits) or digits in seen):
                raise ValueError("上交所融资融券明细有跨日或重复证券")
            seen.add(digits)
            if _exchange(digits) != "SH":
                continue
            name = unicodedata.normalize("NFKC", str(row.get("securityAbbr") or "")).strip()
            if NAME_PART.fullmatch(name) and LETTER.search(name) and not name.upper().startswith(("XD", "XR", "DR")):
                records[digits + ".SH"] = name.replace(" ", "")
        pages.append({"url": url, "response": raw})
        if len(seen) == total:
            return records, pages
        page += 1


class _CollateralTable(HTMLParser):
    def __init__(self):
        super().__init__()
        self.heading: list[str] = []
        self.rows: list[list[str]] = []
        self.row: list[str] | None = None
        self.cell: list[str] | None = None
        self.in_heading = False

    def handle_starttag(self, tag, attrs):
        if tag == "h3":
            self.in_heading = True
        elif tag == "tr":
            self.row = []
            self.cell = None
        elif tag == "td" and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.in_heading:
            self.heading.append(data)
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag == "h3":
            self.in_heading = False
        elif tag == "td" and self.cell is not None and self.row is not None:
            self.row.append("".join(self.cell).strip())
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None
            self.cell = None


def _compact_name(value: str) -> str:
    return "".join(unicodedata.normalize("NFKC", value).split())


def read_collateral_names(html: str, session: date) -> dict[str, str]:
    page = _CollateralTable()
    page.feed(html)
    headings = _compact_name("".join(page.heading))
    date_label = session.strftime("%Y%m%d")
    venues = [venue for venue in ("沪", "深") if f"{venue}市可充抵保证金证券名单({date_label})" in headings]
    if len(venues) != 1:
        raise ValueError("担保品名单的日期或市场不符")
    venue, = venues
    market = "SH" if venue == "沪" else "SZ"
    names, conflicts = {}, set()
    for cells in page.rows:
        if (len(cells) != 5 or _compact_name(cells[0]) != venue + "A"
                or not re.fullmatch(r"[0-9]{6}", cells[1]) or _exchange(cells[1]) != market):
            continue
        code = cells[1] + "." + market
        name = _compact_name(cells[2])
        if not NAME_PART.fullmatch(name) or not LETTER.search(name) or name.upper().startswith(("XD", "XR", "DR")):
            continue
        if code in names and names[code] != name:
            conflicts.add(code)
        names[code] = name
    return {code: name for code, name in names.items() if code not in conflicts}


@dataclass(frozen=True)
class CollateralConfirmation:
    url: str
    notice: Path
    pdf: Path


def read_hongta_collateral_names(text: str) -> dict[str, str]:
    normalized = unicodedata.normalize("NFKC", text)
    if not re.search(r"市\s*场\s+证券代码\s+证券名称\s+折算率", normalized):
        raise ValueError("红塔证券担保品表头不符")
    names: dict[str, set[str]] = defaultdict(set)
    for line in normalized.splitlines():
        match = HONGTA_ROW.fullmatch(line)
        if not match:
            continue
        venue, digits, name = match.groups()
        market = "SH" if venue == "沪A" else "SZ"
        if _exchange(digits) != market:
            continue
        name = _compact_name(name)
        if NAME_PART.fullmatch(name) and LETTER.search(name) and not name.upper().startswith(("XD", "XR", "DR")):
            names[digits + "." + market].add(name)
    return {code: next(iter(values)) for code, values in names.items() if len(values) == 1}


def _hongta_confirmation(archive: Path, supplied: CollateralConfirmation, session: date) -> tuple[dict[str, str], dict]:
    source = HONGTA_NOTICE_URL.fullmatch(supplied.url)
    label = session.strftime("%Y%m%d")
    if not source or source.groups() != (label[:6], label):
        raise ValueError("须使用当日红塔证券担保品公告原址")
    if supplied.notice.stat().st_size > 2 * 1024 * 1024 or supplied.pdf.stat().st_size > MAX_PDF_BYTES:
        raise ValueError("红塔证券担保品公告或 PDF 超出大小范围")
    raw_notice = supplied.notice.read_bytes()
    notice = raw_notice.decode("utf-8-sig")
    links = {urljoin(supplied.url, link) for link in re.findall(r'\bhref=["\']([^"\']+\.pdf)["\']', notice, re.I)}
    exact = [link for link in links if (match := HONGTA_PDF_URL.fullmatch(link)) and match[1] == label]
    if len(exact) != 1 or len(links) != 1:
        raise ValueError("红塔证券担保品公告附件日期或链接不符")
    dated_adjustment = (f"可充抵保证金证券{label}" in notice
                        and f"{session.year}年{session.month}月{session.day}日" in notice)
    # Red Tower publishes a dated full list even on sessions without an adjustment.
    dated_daily_list = (
        re.search(r'<div\b[^>]*\bclass=["\']articleTitle["\'][^>]*>\s*可充抵保证金证券名单\s*</div>', notice)
        and re.search(r'<div\b[^>]*\bclass=["\']articleTime["\'][^>]*>\s*<span>\s*日期[：:]\s*'
                      + re.escape(session.isoformat()) + r'\s*</span>', notice)
        and any(urljoin(supplied.url, link) == exact[0] for link in re.findall(
            r'<a\b[^>]*\bhref=["\']([^"\']+\.pdf)["\'][^>]*>\s*可充抵保证金证券名单'
            + label + r'\.pdf\s*</a>', notice, re.I))
    )
    if not (dated_adjustment or dated_daily_list):
        raise ValueError("红塔证券担保品公告缺少与交易日相符的披露日期")
    pdf = supplied.pdf.read_bytes()
    if not pdf.startswith(b"%PDF-"):
        raise ValueError("红塔证券担保品附件并非 PDF")
    tool = shutil.which("pdftotext")
    if not tool:
        raise RuntimeError("核对红塔证券担保品 PDF 需要 pdftotext")
    result = subprocess.run([tool, "-layout", "-", "-"], input=pdf, capture_output=True, timeout=20, check=True)
    names = read_hongta_collateral_names(result.stdout.decode("utf-8"))
    if len(names) < 1000:
        raise ValueError("红塔证券担保品附件可核对的沪深记录不足")
    return names, {
        "anchorSession": session.isoformat(),
        "confirmationSource": supplied.url,
        "confirmationNoticeSha256": _archive_original(archive, raw_notice, "html"),
        "confirmationPdfSource": exact[0],
        "confirmationPdfSha256": _archive_original(archive, pdf, "pdf"),
    }


def import_collateral_names(conn: sqlite3.Connection, archive: Path, html: Path, url: str, session: date,
                            confirmation: CollateralConfirmation | None = None) -> dict:
    source = COLLATERAL_URL.fullmatch(url)
    if not source or source[1] != session.strftime("%Y%m%d"):
        raise ValueError("请使用对应交易日的华林证券担保品名单原址")
    now = datetime.now(SHANGHAI)
    day = session.isoformat()
    if session >= now.date() or not conn.execute("SELECT 1 FROM calendar WHERE date=?", (day,)).fetchone():
        raise ValueError("须指定已入库的历史交易日")
    status = status_on(conn, day, as_of=now)
    if not status:
        raise ValueError("须保存同日独立 BaoStock 状态")
    if confirmation is not None:
        observed, anchor = _hongta_confirmation(archive, confirmation, session)
    else:
        next_day = conn.execute("SELECT MIN(date) FROM calendar WHERE date>?", (day,)).fetchone()[0]
        if not next_day:
            raise ValueError("须保存次一交易日市场简称")
        source_flag = conn.execute("SELECT value FROM meta WHERE key='securities_source'").fetchone()
        if not source_flag or source_flag[0] != EXCHANGE_SNAPSHOT_SOURCE:
            raise ValueError("次一交易日简称须来自按日记录的沪深交易所快照")
        observed = names_on(conn, next_day, as_of=now)
        # An exchange refresh today cannot certify a prior fallback snapshot.
        for (code,) in conn.execute("SELECT code FROM security_name_observations WHERE session=? AND source<>?",
                                    (next_day, EXCHANGE_SNAPSHOT_SOURCE)):
            observed.pop(code, None)
        if not observed:
            raise ValueError("次一交易日市场简称尚未归档")
        anchor = {"anchorSession": next_day}
    if html.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("担保品名单文件超出大小范围")
    raw = html.read_bytes()
    try:
        original = raw.decode("utf-8-sig")
        encoding = "utf-8-sig"
    except UnicodeDecodeError:
        original = raw.decode("gb18030")
        encoding = "gb18030"
    parsed = read_collateral_names(original, session)
    matched = {}
    name_conflicts = 0
    for code, close, volume in conn.execute("SELECT code,close,volume FROM bars WHERE date=? AND volume>0", (day,)):
        if code not in parsed or code not in observed or code not in status.rows:
            continue
        name, state = parsed[code], status.rows[code]
        if name != _compact_name(observed[code]):
            name_conflicts += 1
        elif state.agrees_with_bar(close, volume) and state.st == is_st_name(name):
            matched[code] = (name, str(close))
    if len(matched) < 100:
        raise ValueError("担保品名单与独立交易状态及市场简称交叉校验不足")
    payload = json.dumps({"session": day, "source": url, "encoding": encoding,
                          "originalHtmlBase64": base64.b64encode(raw).decode("ascii"),
                          "originalSha256": hashlib.sha256(raw).hexdigest(), **anchor,
                          "anchorNames": {code: observed[code] for code in matched}},
                         ensure_ascii=False, sort_keys=True).encode()
    digest, stamp, added = _archive_names(conn, archive, payload, "json", day, now, url, status.sha256, matched)
    return {"day": day, "sha256": digest, "source": url, "observedAt": stamp, "statusSha256": status.sha256,
            **anchor, "parsed": len(parsed), "matched": len(matched), "nameConflicts": name_conflicts, "added": added}


def _archive_original(archive: Path, body: bytes, extension: str) -> str:
    digest = hashlib.sha256(body).hexdigest()
    archive.mkdir(parents=True, exist_ok=True)
    target = archive / f"{digest}.{extension}"
    if not target.exists():
        with NamedTemporaryFile(dir=archive, delete=False) as handle:
            handle.write(body)
            temporary = Path(handle.name)
        temporary.replace(target)
    if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
        raise ValueError("历史简称原件摘要不一致")
    return digest


def _archive_names(conn: sqlite3.Connection, archive: Path, body: bytes, extension: str, day: str,
                   observed: datetime, url: str, status_digest: str,
                   matched: dict[str, tuple[str, str]]) -> tuple[str, str, bool]:
    digest = _archive_original(archive, body, extension)
    stamp = observed.isoformat(timespec="microseconds")
    with conn:
        added = conn.execute("INSERT OR IGNORE INTO published_name_archive VALUES(?,?,?,?,?)",
                             (digest, day, stamp, url, status_digest)).rowcount
        if added:
            conn.executemany("INSERT INTO published_name VALUES(?,?,?,?)", [
                (digest, code, *values) for code, values in sorted(matched.items())
            ])
        else:
            stamp = conn.execute("SELECT observed_at FROM published_name_archive WHERE sha256=?", (digest,)).fetchone()[0]
    return digest, stamp, bool(added)


def published_names_on(conn: sqlite3.Connection, day: str, as_of: datetime) -> tuple[dict[str, str], str | None]:
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='published_name_archive'").fetchone():
        return {}, None
    names: dict[str, set[str]] = defaultdict(set)
    digests = set()
    for digest, code, name in conn.execute(
        """SELECT a.sha256,n.code,n.name FROM published_name_archive a JOIN published_name n ON n.archive_sha256=a.sha256
           WHERE a.session=? AND a.observed_at<=?""", (day, as_of.astimezone(SHANGHAI).isoformat(timespec="microseconds")),
    ):
        names[code].add(name)
        digests.add(digest)
    merged = {code: next(iter(values)) for code, values in names.items() if len(values) == 1}
    return merged, hashlib.sha256(":".join(sorted(digests)).encode()).hexdigest() if digests else None
