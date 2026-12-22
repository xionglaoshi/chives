"""State Administration of Foreign Exchange releases: quarterly balance of payments and monthly goods-and-services trade.

Both pages carry their table as plain text rows. Parsers are pure and strict: a row-number check on the
quarterly table and fixed column counts mean any layout change raises `SafeParseError` instead of mis-reading cells.
"""

from __future__ import annotations

import html as htmllib
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Callable

from .macro_store import MacroStore, Obs

HOST = "www.safe.gov.cn"
LIST_PATH = "/safe/sjjd/index.html"
PUBLISHER = "国家外汇管理局"
CST = "+08:00"
MAX_BACKFILL_PAGES = 8
INCREMENTAL_PAGES = 2


class SafeParseError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class ReleaseLink:
    title: str
    path: str
    period: str


@dataclass(frozen=True)
class ParsedRelease:
    title: str
    period: str
    published_at: str | None
    observations: list[Obs]


_QUARTERS = {"一": 1, "二": 2, "三": 3, "四": 4}
_BOP_TITLE = re.compile(r"(\d{4})年([一二三四])季度[^，。]*?国际收支平衡表")
_TRADE_TITLE = re.compile(r"(\d{4})年(\d{1,2})月我国国际收支货物和服务贸易数据")


def bop_period(title: str) -> str | None:
    match = _BOP_TITLE.search(title)
    return f"{match[1]}Q{_QUARTERS[match[2]]}" if match else None


def trade_period(title: str) -> str | None:
    match = _TRADE_TITLE.search(title)
    if not match or not 1 <= int(match[2]) <= 12:
        return None
    return f"{match[1]}-{int(match[2]):02d}"


def list_releases(page: str, period_of: Callable[[str], str | None]) -> list[ReleaseLink]:
    """Every matching release on the page, in page order (newest first). A period can have several:
    the preliminary figures and, later, the revised table."""
    found: dict[str, ReleaseLink] = {}
    for match in re.finditer(r'<a\b[^>]*?href="(/safe/\d{4}/\d{4}/\d+\.html)"[^>]*>(.*?)</a>', page, re.S):
        title = re.sub(r"\s+", "", htmllib.unescape(re.sub(r"<[^>]+>", "", match[2])))
        period = period_of(title)
        if period and match[1] not in found:
            found[match[1]] = ReleaseLink(title, match[1], period)
    return list(found.values())


def extract_release(page: str) -> str:
    """Page HTML -> 'title\\npublished\\nbody' with every table cell on its own line."""
    title_match = re.search(r"<title>\s*([^<]*?)\s*</title>", page)
    time_match = re.search(r"(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})", page)
    start = page.find('class="detail_content"')
    if not title_match or start < 0:
        raise SafeParseError("page_layout_changed")
    body = re.sub(r"<script.*?</script>|<style.*?</style>|<!--.*?-->", "", page[page.find(">", start) + 1 :], flags=re.S)
    body = re.sub(r"</(p|tr|td|th|li|div|h\d)>|<br\s*/?>", "\n", body)
    body = htmllib.unescape(re.sub(r"<[^>]+>", "", body))
    text = "\n".join(line for line in (re.sub(r"\s+", " ", raw).strip() for raw in body.splitlines()) if line)
    if not text:
        raise SafeParseError("page_layout_changed")
    title = re.sub(r"_数据解读.*$", "", htmllib.unescape(title_match[1]).strip())
    return f"{title}\n{time_match[1] if time_match else ''}\n{text}"


def _published(stamp: str) -> str | None:
    match = re.fullmatch(r"(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})", stamp)
    return f"{match[1]}T{match[2]}{CST}" if match else None


_CODE = re.compile(r"^(?:其中[：:]\s*)?(\d+(?:\.[A-Za-z0-9]+)*)\.?\s*(.+)$")
_NUMBER = re.compile(r"-?\d+(?:\.\d+)?")


def _cell(token: str) -> float | None:
    token = token.strip().replace(",", "")
    if token in ("/", "-", "—", ""):
        return None
    if not _NUMBER.fullmatch(token):
        raise SafeParseError(f"bad_cell:{token[:12]}")
    return float(token)


def _squeeze(line: str) -> str:
    return re.sub(r"\s+", "", line)


def _header_at(lines: list[str], start: int, header: tuple[str, ...]) -> int | None:
    for index in range(start, len(lines) - len(header)):
        if all(_squeeze(lines[index + offset]) == cell for offset, cell in enumerate(header)):
            return index
    return None


# --------------------------------------------------------------------------- quarterly balance of payments
_BOP_HEADER = ("项目", "行次", "亿元", "亿美元", "亿SDR")
_BOP_CURRENCIES = ("cny", "usd", "sdr")
_BOP_REQUIRED = ("1", "1.A", "1.A.a", "1.A.b", "1.B", "1.C", "2", "2.1", "2.2")
_SUB_ROWS = {"贷方": "credit", "借方": "debit", "资产": "asset", "负债": "liability"}


def _bop_table(lines: list[str], start: int, prefix: str, period: str, caption: str | None = None) -> tuple[list[Obs], int]:
    """`caption`, when given, must appear on the line above the table (guards against reading the
    cumulative table as the quarterly one if the quarterly table disappears)."""
    head = _header_at(lines, start, _BOP_HEADER)
    if head is None:
        raise SafeParseError("missing_table")
    if caption is not None and (head == 0 or caption not in lines[head - 1].replace(" ", "")):
        raise SafeParseError("caption_mismatch")
    index = head + len(_BOP_HEADER)
    obs: list[Obs] = []
    code: str | None = None
    expected = 1
    seen: set[str] = set()
    while index + 4 < len(lines) and re.fullmatch(r"\d+", lines[index + 1]):
        label = lines[index]
        if int(lines[index + 1]) != expected:
            raise SafeParseError("row_number_mismatch")
        expected += 1
        if label in _SUB_ROWS:
            if code is None:
                raise SafeParseError("orphan_row")
            slot, name = f"{code}_{_SUB_ROWS[label]}", label
        else:
            match = _CODE.match(label)
            if not match:
                raise SafeParseError(f"unexpected_row:{label[:20]}")
            code, name = match[1], match[2].strip()
            slot = code
            seen.add(code)
        for ccy, token in zip(_BOP_CURRENCIES, lines[index + 2 : index + 5]):
            unit = {"cny": "亿元", "usd": "亿美元", "sdr": "亿SDR"}[ccy]
            value = _cell(token)
            if value is not None:  # "/" marks a figure that is not published (net errors and omissions)
                obs.append(Obs(period, f"{prefix}{slot}_{ccy}", value, unit, name))
        index += 5
    if expected < 30:
        raise SafeParseError("table_too_short")
    for key in _BOP_REQUIRED:
        if key not in seen:
            raise SafeParseError(f"missing:{key}")
    return obs, index


def parse_bop(text: str) -> ParsedRelease:
    parts = text.split("\n", 2)
    if len(parts) < 3:
        raise SafeParseError("empty_release")
    title, stamp, body = parts[0].strip(), parts[1].strip(), parts[2]
    period = bop_period(title)
    if period is None:
        raise SafeParseError("unknown_title")
    lines = body.split("\n")
    quarter_name = {1: "一", 2: "二", 3: "三", 4: "四"}[int(period[-1])]
    quarter, end = _bop_table(lines, 0, "", period, f"{period[:4]}年{quarter_name}季度")
    observations = list(quarter)
    try:
        cumulative, _ = _bop_table(lines, end, "ytd_", period)
        observations += cumulative
    except SafeParseError as exc:
        if exc.code != "missing_table":
            raise
    return ParsedRelease(title, period, _published(stamp), observations)


# --------------------------------------------------------------------------- monthly goods and services
_TRADE_HEADER = ("项目", "按人民币计值", "（亿元）", "按美元计值", "（亿美元）")
_TRADE_REQUIRED = ("0", "1", "2", "2.1", "2.12")


def parse_trade(text: str) -> ParsedRelease:
    parts = text.split("\n", 2)
    if len(parts) < 3:
        raise SafeParseError("empty_release")
    title, stamp, body = parts[0].strip(), parts[1].strip(), parts[2]
    period = trade_period(title)
    if period is None:
        raise SafeParseError("unknown_title")
    lines = body.split("\n")
    head = _header_at(lines, 0, _TRADE_HEADER)
    if head is None:
        raise SafeParseError("missing_table")
    index = head + len(_TRADE_HEADER)
    obs: list[Obs] = []
    code: str | None = None
    seen: set[str] = set()
    while index + 2 < len(lines) and not lines[index].startswith("注"):
        label = lines[index]
        if label in _SUB_ROWS:
            if code is None:
                raise SafeParseError("orphan_row")
            slot, name = f"{code}_{_SUB_ROWS[label]}", label
        else:
            match = _CODE.match(label)
            code = match[1] if match else "0"
            name = re.sub(r"差额$", "", match[2].strip() if match else label.strip())
            slot = code
            seen.add(code)
        for ccy, unit, token in (("cny", "亿元", lines[index + 1]), ("usd", "亿美元", lines[index + 2])):
            value = _cell(token)
            if value is not None:
                obs.append(Obs(period, f"{slot}_{ccy}", value, unit, name))
        index += 3
    for key in _TRADE_REQUIRED:
        if key not in seen:
            raise SafeParseError(f"missing:{key}")
    return ParsedRelease(title, period, _published(stamp), obs)


# --------------------------------------------------------------------------- collection
Get = Callable[[str, str], str]


@dataclass(frozen=True)
class Kind:
    indicator_id: str
    frequency: str
    period_of: Callable[[str], str | None]
    parse: Callable[[str], ParsedRelease]
    backfill_periods: int


KINDS: dict[str, Kind] = {
    "balance_of_payments": Kind("balance_of_payments", "季", bop_period, parse_bop, 4),
    "bop_goods_services": Kind("bop_goods_services", "月", trade_period, parse_trade, 8),
}


def _path_date(path: str) -> str:
    """'/safe/2026/0929/27942.html' -> '20260929' (releases are dated by their address)."""
    match = re.search(r"/safe/(\d{4})/(\d{4})/", path)
    return f"{match[1]}{match[2]}" if match else ""


def _list_path(number: int) -> str:
    return LIST_PATH if number == 0 else f"/safe/sjjd/index_{number + 1}.html"  # the column has no index_1


def collect(kind_id: str, store: MacroStore, get: Get, *, now: datetime) -> dict[str, int]:
    """First run: newest release of each of the latest periods. Later runs: any release not seen before,
    oldest first, so a revised table lands after its preliminary one and is recorded as a revision."""
    kind = KINDS[kind_id]
    seen_urls = store.release_urls(kind.indicator_id)
    backfill = not seen_urls
    links: dict[str, ReleaseLink] = {}
    for number in range(MAX_BACKFILL_PAGES if backfill else INCREMENTAL_PAGES):
        try:
            page = get(HOST, _list_path(number))
        except Exception:
            if number == 0:
                raise
            break
        for link in list_releases(page, kind.period_of):
            links.setdefault(link.path, link)
        if backfill and len({link.period for link in links.values()}) >= kind.backfill_periods:
            break
    if not links and backfill:
        raise SafeParseError("empty_list")
    if backfill:
        newest: dict[str, ReleaseLink] = {}
        for link in links.values():
            newest.setdefault(link.period, link)
        todo = sorted(newest.values(), key=lambda link: link.period)[-kind.backfill_periods:]
    else:
        latest: dict[str, str] = {}
        for url, period in seen_urls.items():
            latest[period] = max(latest.get(period, ""), _path_date(url))
        todo = [
            link for link in reversed(list(links.values()))
            if f"https://{HOST}{link.path}" not in seen_urls and _path_date(link.path) > latest.get(link.period, "")
        ]
    totals = {"inserted": 0, "revised": 0, "unchanged": 0}
    for link in todo:
        parsed = kind.parse(extract_release(get(HOST, link.path)))
        if parsed.period != link.period:
            raise SafeParseError("period_mismatch")
        counts = store.put_observations(
            kind.indicator_id, kind.frequency, parsed.observations, observed_at=now,
            published_at={parsed.period: parsed.published_at} if parsed.published_at else None,
            published_basis="official", backfill=backfill,
        )
        store.put_release(kind.indicator_id, parsed.period, PUBLISHER, parsed.title,
                          f"https://{HOST}{link.path}", parsed.published_at)
        for key in totals:
            totals[key] += counts[key]
    return totals
