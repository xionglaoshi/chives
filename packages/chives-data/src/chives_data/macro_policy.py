"""Release calendar and official policy lists.

Two small, structured feeds the macro analysis needs besides the numbers themselves:
* the National Bureau of Statistics' yearly release schedule (when each indicator is due next);
* title / date / link lists from official policy columns (central bank, finance ministry, securities regulator).

Only titles, dates and links are kept; no article bodies and no interpretation.
"""

from __future__ import annotations

import html as htmllib
import json
import re
from dataclasses import dataclass
from datetime import date, datetime
from typing import Callable

from .macro_store import MacroStore

STATS_HOST = "www.stats.gov.cn"
CALENDAR_PATH = "/sj/fbrc/bnxxfb/"
CALENDAR_JOB = "stats_calendar"
POLICY_JOB = "policy_events"


class FeedParseError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


# --------------------------------------------------------------------------- release calendar
@dataclass(frozen=True)
class CalendarEntry:
    item: str
    release_date: str
    release_time: str | None


#: schedule row name (substring) -> indicator ids it applies to
SCHEDULE_INDICATORS: dict[str, tuple[str, ...]] = {
    "居民消费价格指数": ("cpi",),
    "工业生产者价格指数": ("ppi",),
    "采购经理指数": ("pmi",),
    "国民经济运行情况": ("gdp",),
    "规模以上工业生产": ("industrial_output",),
    "固定资产投资": ("fixed_investment",),
    "房地产开发和销售": ("real_estate",),
    "社会消费品零售总额": ("retail_sales",),
    "全国居民收支": ("household_income",),
    "商品住宅销售价格指数": ("house_price_70",),
}
_WEEKDAYS = "一二三四五六日"


def _cells(row_html: str) -> list[str]:
    return [
        re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", "", cell))).strip()
        for cell in re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", row_html, re.S)
    ]


def _dates_in(cell: str, year: int, month: int) -> list[date]:
    """'4/三注531/二' -> two dates; footnote digits glued to the next day are told apart by the weekday."""
    found: list[date] = []
    for digits, weekday in re.findall(r"(\d{1,4})/([一二三四五六日])", cell):
        for width in (2, 1):
            tail = digits[-width:]
            try:
                candidate = date(year, month, int(tail))
            except ValueError:
                continue
            if _WEEKDAYS[candidate.weekday()] == weekday:
                found.append(candidate)
                break
        else:
            raise FeedParseError("weekday_mismatch")
    return found


def parse_calendar(page: str) -> list[CalendarEntry]:
    year_match = re.search(r"(\d{4})年国家统计局主要统计信息发布日程表", page)
    if not year_match:
        raise FeedParseError("calendar_layout_changed")
    year = int(year_match[1])
    rows = [_cells(row) for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", page, re.S)]
    entries: list[CalendarEntry] = []
    for index, cells in enumerate(rows):
        if len(cells) < 14 or not cells[0].isdigit():
            continue
        item = cells[1]
        dates: list[date] = []
        for month, cell in enumerate(cells[2:14], start=1):
            dates += _dates_in(cell, year, month)
        times = rows[index + 1] if index + 1 < len(rows) else []
        times = [t for t in times if re.fullmatch(r"\d{1,2}:\d{2}", t)]
        if len(times) == len(dates):
            paired: list[str | None] = list(times)
        elif times and len(set(times)) == 1:
            paired = [times[0]] * len(dates)
        else:
            paired = [None] * len(dates)
        entries += [CalendarEntry(item, d.isoformat(), t) for d, t in zip(dates, paired)]
    wanted = {"居民消费价格指数", "国民经济运行情况"}
    present = {key for key in wanted for entry in entries if key in entry.item}
    if present != wanted:
        raise FeedParseError("calendar_items_missing")
    return entries


def collect_calendar(store: MacroStore, get: Callable[[str, str], str], *, now: datetime) -> int:
    entries = parse_calendar(get(STATS_HOST, CALENDAR_PATH))
    year = int(entries[0].release_date[:4])
    store.put_calendar(year, [(e.item, e.release_date, e.release_time) for e in entries], now)
    return len(entries)


# --------------------------------------------------------------------------- policy lists
@dataclass(frozen=True)
class PolicyItem:
    title: str
    url: str
    published_at: str


@dataclass(frozen=True)
class Feed:
    id: str
    publisher: str
    category: str
    host: str
    paths: tuple[str, ...]
    parse: Callable[[str], list[PolicyItem]]


_PBOC_ITEM = re.compile(
    r"<a\b([^>]*?)href=[\"']([^\"']*/\d{10,}/index\.html)[\"']([^>]*)>(.*?)</a>\s*(?:</font>)?\s*"
    r"<span class=\"hui12\">\s*(\d{4}-\d{2}-\d{2})\s*</span>",
    re.S,
)
_TITLE_ATTR = re.compile(r"title=[\"']([^\"']+)[\"']")


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", "", text))).strip()


def parse_pboc_list(page: str) -> list[PolicyItem]:
    items: dict[str, PolicyItem] = {}
    for before, href, after, inner, day in _PBOC_ITEM.findall(page):
        attr = _TITLE_ATTR.search(before + " " + after)
        title = _clean(attr[1]) if attr else _clean(inner)
        url = href if href.startswith("http") else f"https://www.pbc.gov.cn{href}"
        if title:
            items.setdefault(url, PolicyItem(title, url, day))
    if not items:
        raise FeedParseError("list_layout_changed")
    return sorted(items.values(), key=lambda i: i.published_at, reverse=True)


_MOF_ITEM = re.compile(
    r"<li>\s*<a\b[^>]*?href=[\"']([^\"']+)[\"'][^>]*>([^<]*)</a>\s*<span>\s*(\d{4}-\d{2}-\d{2})\s*</span>\s*</li>"
)


def parse_mof_list(page: str) -> list[PolicyItem]:
    items = [PolicyItem(_clean(title), href, day) for href, title, day in _MOF_ITEM.findall(page) if _clean(title)]
    if not items:
        raise FeedParseError("list_layout_changed")
    return items


def parse_csrc_json(text: str) -> list[PolicyItem]:
    try:
        results = json.loads(text)["data"]["results"]
    except (ValueError, KeyError, TypeError):
        raise FeedParseError("list_layout_changed") from None
    items: list[PolicyItem] = []
    for row in results:
        title, url, stamp = row.get("title"), row.get("url"), str(row.get("publishedTimeStr") or "")
        if not title or not url or not re.match(r"\d{4}-\d{2}-\d{2}", stamp):
            raise FeedParseError("list_layout_changed")
        items.append(PolicyItem(_clean(str(title)), "https:" + url if url.startswith("//") else url, stamp[:10]))
    if not items:
        raise FeedParseError("list_layout_changed")
    return items


_CSRC_PATH = (
    "/searchList/a1a078ee0bc54721ab6b148884c784a8?_isAgg=true&_isJson=true&_pageSize=18&_template=index"
    "&_rangeTimeGte=&_channelName=&page={page}"
)
FEEDS: tuple[Feed, ...] = (
    Feed("pboc_open_market", "中国人民银行", "open_market", "www.pbc.gov.cn",
         ("/zhengcehuobisi/125207/125213/125431/index.html",), parse_pboc_list),
    Feed("pboc_rate", "中国人民银行", "rate", "www.pbc.gov.cn",
         ("/zhengcehuobisi/125207/125213/125440/index.html",), parse_pboc_list),
    Feed("pboc_news", "中国人民银行", "news", "www.pbc.gov.cn",
         ("/goutongjiaoliu/113456/113469/index.html",), parse_pboc_list),
    Feed("mof_policy", "财政部", "fiscal", "www.mof.gov.cn", ("/zhengwuxinxi/zhengcefabu/",), parse_mof_list),
    Feed("csrc_news", "中国证监会", "regulatory", "www.csrc.gov.cn",
         (_CSRC_PATH.format(page=1), _CSRC_PATH.format(page=2)), parse_csrc_json),
)
CATEGORIES = ("open_market", "rate", "fiscal", "regulatory", "news")
PUBLISHERS = {"pboc": "中国人民银行", "mof": "财政部", "csrc": "中国证监会"}


def collect_policy(store: MacroStore, get: Callable[[str, str], str], *, now: datetime) -> dict[str, int]:
    """Read every feed; one feed failing is recorded but does not stop the others. Raises if none could be read."""
    added: dict[str, int] = {}
    errors: list[str] = []
    for feed in FEEDS:
        try:
            items: list[PolicyItem] = []
            for path in feed.paths:
                items += feed.parse(get(feed.host, path))
            added[feed.id] = store.put_policy_items(
                [(feed.publisher, feed.category, i.title, i.url, i.published_at) for i in items], now
            )
        except Exception as exc:  # noqa: BLE001 - isolate feeds from each other
            errors.append(f"{feed.id}:{getattr(exc, 'code', type(exc).__name__)}")
    if len(errors) == len(FEEDS):
        raise FeedParseError("all_feeds_failed:" + ",".join(errors))
    if errors:
        added["_errors"] = len(errors)
    return added
