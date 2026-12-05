"""National Bureau of Statistics releases read from the article pages: real estate and household income.

Both articles carry their main table as plain text, so no attachment parsing is needed. As with the
central-bank parser, `parse_*` are pure functions over the extracted text and raise `StatsParseError`
instead of returning partial output.
"""

from __future__ import annotations

import html as htmllib
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Callable

from .macro_store import MacroStore, Obs

HOST = "www.stats.gov.cn"
LIST_PATH = "/sj/zxfb/"
PUBLISHER = "国家统计局"
CST = "+08:00"
MAX_BACKFILL_PAGES = 12
INCREMENTAL_PAGES = 2


class StatsParseError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class ArticleLink:
    title: str
    path: str
    period: str


@dataclass(frozen=True)
class ParsedArticle:
    title: str
    period: str
    published_at: str | None
    observations: list[Obs]


# --------------------------------------------------------------------------- titles
_RE_TITLE = re.compile(r"(\d{4})年1[—\-–](\d{1,2})月份全国房地产市场基本情况")
_INC_TITLE = re.compile(r"(\d{4})年(一季度|上半年|前三季度|全年)?(?:全国)?居民收入和消费支出情况")
_INC_MONTH = {"一季度": 3, "上半年": 6, "前三季度": 9, "全年": 12}


def real_estate_period(title: str) -> str | None:
    match = _RE_TITLE.search(title)
    if not match or not 1 <= int(match[2]) <= 12:
        return None
    return f"{match[1]}-{int(match[2]):02d}"


def income_period(title: str) -> str | None:
    match = _INC_TITLE.search(title)
    if not match:
        return None
    return f"{match[1]}-{_INC_MONTH.get(match[2] or '全年'):02d}"


def list_articles(page: str, period_of: Callable[[str], str | None]) -> list[ArticleLink]:
    found: dict[str, ArticleLink] = {}
    for match in re.finditer(r'<a\b[^>]*?href="\./(\d{6}/t\d+_\d+\.html)"[^>]*>(.*?)</a>', page, re.S):
        title = re.sub(r"\s+", "", htmllib.unescape(re.sub(r"<[^>]+>", "", match[2])))
        period = period_of(title)
        if period and period not in found:
            found[period] = ArticleLink(title, f"{LIST_PATH}{match[1]}", period)
    return sorted(found.values(), key=lambda link: link.period, reverse=True)


# --------------------------------------------------------------------------- extraction
def extract_article(page: str) -> str:
    """Page HTML -> 'title\\npublished\\nbody' text; the body keeps the main table row by row."""
    title_match = re.search(r"<title>\s*([^<]*?)\s*</title>", page)
    time_match = re.search(r"(\d{4}/\d{2}/\d{2} \d{2}:\d{2})", page)
    start = page.find('class="txt-content"')
    if not title_match or start < 0:
        raise StatsParseError("page_layout_changed")
    body = page[page.find(">", start) + 1 :]
    cut = body.find("您的浏览器不支持")
    if cut > 0:
        body = body[:cut]
    body = re.sub(r"<script.*?</script>|<style.*?</style>", "", body, flags=re.S)
    body = re.sub(r"</(p|tr|td|th|li|div|h\d)>|<br\s*/?>", "\n", body)
    body = htmllib.unescape(re.sub(r"<[^>]+>", "", body)).replace("\xa0", " ")
    lines = [line.strip() for line in body.splitlines()]
    text = "\n".join(line for line in lines if line)
    if not text:
        raise StatsParseError("page_layout_changed")
    title = re.sub(r"\s*-\s*国家统计局\s*$", "", htmllib.unescape(title_match[1]).strip())
    stamp = time_match[1].replace("/", "-") if time_match else ""
    return f"{title}\n{stamp}\n{text}"


def _published(stamp: str) -> str | None:
    match = re.fullmatch(r"(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})", stamp)
    return f"{match[1]}T{match[2]}:00{CST}" if match else None


# --------------------------------------------------------------------------- table walking
_NUMBER = re.compile(r"[-+−－]?\d+(?:\.\d+)?")


def _value(token: str) -> float | None:
    match = _NUMBER.fullmatch(token.strip())
    return float(match[0].replace("−", "-").replace("－", "-")) if match else None


def _table_lines(text: str, start_marker: str, end_markers: tuple[str, ...]) -> list[str]:
    lines = text.split("\n")
    begin = next((i for i, line in enumerate(lines) if line.startswith(start_marker)), None)
    if begin is None:
        raise StatsParseError("missing_table")
    out: list[str] = []
    for line in lines[begin + 1 :]:
        if any(line.startswith(marker) for marker in end_markers):
            break
        out.append(line)
    return out


_HEADER_NOISE = {"指标", "绝对量", "同比增长（%）", "同比增长", "（括号内为实际增速）", "绝对量（元）"}


def _is_header(line: str) -> bool:
    squeezed = re.sub(r"\s+", "", line)
    return squeezed in _HEADER_NOISE or squeezed.startswith(("同比增长", "比上年增长", "绝对量", "（括号内"))


# --------------------------------------------------------------------------- real estate
_RE_GROUPS: dict[str, tuple[str, str]] = {
    "房地产开发投资": ("invest", "亿元"),
    "房屋施工面积": ("construction_area", "万平方米"),
    "房屋新开工面积": ("new_start_area", "万平方米"),
    "房屋竣工面积": ("completed_area", "万平方米"),
    "新建商品房销售面积": ("sales_area", "万平方米"),
    "二手房交易网签面积": ("resale_signed_area", "万平方米"),
    "新建商品房销售额": ("sales_value", "亿元"),
    "商品房待售面积": ("unsold_area", "万平方米"),
    "房地产开发企业本年到位资金": ("funds", "亿元"),
}
_RE_SUBS = {
    "住宅": "res", "办公楼": "office", "商业营业用房": "commercial", "国内贷款": "domestic_loan",
    "利用外资": "foreign", "自筹资金": "self_raised", "定金及预收款": "deposits", "个人按揭贷款": "mortgage",
}
_RE_RESIDENTIAL = ("invest", "construction_area", "new_start_area", "completed_area", "sales_area",
                   "sales_value", "unsold_area")


def parse_real_estate(text: str) -> ParsedArticle:
    parts = text.split("\n", 2)
    if len(parts) < 3:
        raise StatsParseError("empty_article")
    title, stamp, body = parts[0].strip(), parts[1].strip(), parts[2]
    period = real_estate_period(title)
    if period is None:
        raise StatsParseError("unknown_title")
    lines = _table_lines(body, "表1", ("点击下载", "表2"))
    obs: list[Obs] = []
    seen: set[str] = set()
    group: str | None = None
    index = 0
    while index < len(lines):
        line = lines[index]
        label = re.sub(r"^其中[：:]", "", line).strip()
        if _is_header(label) or line.startswith("表1"):
            index += 1
            continue
        absolute = _value(lines[index + 1]) if index + 1 < len(lines) else None
        growth = _value(lines[index + 2]) if index + 2 < len(lines) else None
        name = re.sub(r"[（(].*?[）)]$", "", label)
        if name in _RE_GROUPS:
            if absolute is None or growth is None:
                raise StatsParseError(f"bad_row:{name}")
            group, unit = _RE_GROUPS[name]
            key = group
        elif name in _RE_SUBS and group is not None:
            if absolute is None or growth is None:
                raise StatsParseError(f"bad_row:{name}")
            key, unit = f"{group}_{_RE_SUBS[name]}", _group_unit(group)
        else:
            raise StatsParseError(f"unexpected_row:{line[:20]}")
        if key in seen:
            raise StatsParseError(f"duplicate_row:{key}")
        seen.add(key)
        obs.append(Obs(period, key, absolute, unit, f"{name}（1—{int(period[5:])}月累计）" if key == group else name))
        obs.append(Obs(period, f"{key}_yoy", growth, "%", f"{name}同比（可比口径）"))
        index += 3
    for name, (key, _unit) in _RE_GROUPS.items():
        if key not in seen and key != "resale_signed_area":  # absent from the early-2026 tables
            raise StatsParseError(f"missing:{key}")
    for key in _RE_RESIDENTIAL:
        if f"{key}_res" not in seen:
            raise StatsParseError(f"missing:{key}_res")
    return ParsedArticle(title, period, _published(stamp), obs)


def _group_unit(group: str) -> str:
    return next(unit for key, unit in _RE_GROUPS.values() if key == group)


# --------------------------------------------------------------------------- household income
_ROOTS = {
    "全国居民人均可支配收入": "income",
    "全国居民人均可支配收入中位数": "income_median",
    "全国居民人均消费支出": "consumption",
}
_RESIDENCE = {"城镇居民": "urban", "农村居民": "rural"}
_SOURCES = {"工资性收入": "wage", "经营净收入": "business", "财产净收入": "property", "转移净收入": "transfer"}
_CATEGORIES = {
    "食品烟酒": "food", "衣着": "clothing", "居住": "housing", "生活用品及服务": "household",
    "交通通信": "transport", "教育文化娱乐": "education", "医疗保健": "health", "其他用品及服务": "other",
}
_GROWTH = re.compile(r"([-+−－]?\d+(?:\.\d+)?)(?:[（(]([-+−－]?\d+(?:\.\d+)?)[）)])?")


def parse_household_income(text: str) -> ParsedArticle:
    parts = text.split("\n", 2)
    if len(parts) < 3:
        raise StatsParseError("empty_article")
    title, stamp, body = parts[0].strip(), parts[1].strip(), parts[2]
    period = income_period(title)
    if period is None:
        raise StatsParseError("unknown_title")
    lines = _table_lines(body, "表1", ("注", "点击下载", "表2"))
    obs: list[Obs] = []
    seen: set[str] = set()
    root: str | None = None
    mode: str | None = None
    index = 0
    while index < len(lines):
        line = lines[index]
        if _is_header(line) or line.startswith("表1"):
            index += 1
            continue
        if line.startswith("按常住地分"):
            mode = "residence"
            index += 1
            continue
        if line.startswith("按收入来源分"):
            mode = "source"
            index += 1
            continue
        if line.startswith("按消费类别分"):
            mode = "category"
            index += 1
            continue
        name = re.sub(r"^（[一二三四五六七八九十]+）", "", line)
        absolute = _value(lines[index + 1]) if index + 1 < len(lines) else None
        growth = _GROWTH.fullmatch(lines[index + 2].replace(" ", "")) if index + 2 < len(lines) else None
        if absolute is None or growth is None:
            raise StatsParseError(f"bad_row:{line[:20]}")
        if name in _ROOTS:
            root, mode = _ROOTS[name], None
            key = root
        elif mode == "residence" and name in _RESIDENCE and root:
            key = f"{root}_{_RESIDENCE[name]}"
        elif mode == "source" and name in _SOURCES and root:
            key = f"{root}_{_SOURCES[name]}"
        elif mode == "category" and name in _CATEGORIES and root:
            key = f"{root}_{_CATEGORIES[name]}"
        else:
            raise StatsParseError(f"unexpected_row:{line[:20]}")
        if key in seen:
            raise StatsParseError(f"duplicate_row:{key}")
        seen.add(key)
        obs.append(Obs(period, key, absolute, "元", f"{name}（人均，年内累计）"))
        obs.append(Obs(period, f"{key}_yoy", float(growth[1].replace("−", "-").replace("－", "-")), "%", f"{name}同比（名义）"))
        if growth[2] is not None:
            obs.append(Obs(period, f"{key}_yoy_real", float(growth[2].replace("−", "-").replace("－", "-")), "%", f"{name}同比（实际）"))
        index += 3
    required = ["income", "income_urban", "income_rural", "income_wage", "income_business", "income_property",
                "income_transfer", "income_median", "income_median_urban", "income_median_rural", "consumption",
                "consumption_urban", "consumption_rural", *(f"consumption_{c}" for c in _CATEGORIES.values())]
    for key in required:
        if key not in seen:
            raise StatsParseError(f"missing:{key}")
    return ParsedArticle(title, period, _published(stamp), obs)


# --------------------------------------------------------------------------- collection
Get = Callable[[str, str], str]


@dataclass(frozen=True)
class Kind:
    indicator_id: str
    frequency: str
    period_of: Callable[[str], str | None]
    parse: Callable[[str], ParsedArticle]
    backfill_periods: int


KINDS: dict[str, Kind] = {
    "real_estate": Kind("real_estate", "月", real_estate_period, parse_real_estate, 8),
    "household_income": Kind("household_income", "季", income_period, parse_household_income, 4),
}


def _list_page(get: Get, number: int) -> str:
    return get(HOST, LIST_PATH if number == 0 else f"{LIST_PATH}index_{number}.html")


def collect(kind_id: str, store: MacroStore, get: Get, *, now: datetime) -> dict[str, int]:
    """Read list pages (newest first) until every wanted article is seen, then parse the ones not stored yet."""
    kind = KINDS[kind_id]
    have = store.periods(kind.indicator_id)
    backfill = not have
    pages = MAX_BACKFILL_PAGES if backfill else INCREMENTAL_PAGES
    wanted: dict[str, ArticleLink] = {}
    for number in range(pages):
        try:
            page = _list_page(get, number)
        except Exception:
            if number == 0:
                raise
            break
        for link in list_articles(page, kind.period_of):
            if link.period not in have:
                wanted.setdefault(link.period, link)
        if backfill and len(wanted) >= kind.backfill_periods:
            break
    if not wanted and not have:
        raise StatsParseError("empty_list")
    todo = sorted(wanted.values(), key=lambda link: link.period)[-kind.backfill_periods:]
    totals = {"inserted": 0, "revised": 0, "unchanged": 0}
    for link in todo:
        parsed = kind.parse(extract_article(get(HOST, link.path)))
        if parsed.period != link.period:
            raise StatsParseError("period_mismatch")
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
