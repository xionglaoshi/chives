"""People's Bank of China monthly financial-statistics report: discovery, extraction, parsing.

The report (社会融资规模存量/增量、货币供应量、存贷款) is the only official source for the
social-financing aggregate. `parse_report` is a pure function over the extracted text: it either
returns every required series or raises `PbocParseError` — never a partial result.
"""

from __future__ import annotations

import html as htmllib
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Callable

from .macro_store import MacroStore, Obs

HOST = "www.pbc.gov.cn"
LIST_PATH = "/diaochatongjisi/116219/116225/index.html"
PUBLISHER = "中国人民银行"
CST = "+08:00"


class PbocParseError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class ReportLink:
    title: str
    path: str
    period: str


@dataclass(frozen=True)
class ParsedReport:
    title: str
    period: str
    published_at: str | None
    observations: list[Obs]


# --------------------------------------------------------------------------- discovery / extraction
_TITLE_RE = re.compile(r"(\d{4})年(?:(\d{1,2})月|(一季度|上半年|前三季度))?金融统计数据报告")
_QUARTER_MONTH = {"一季度": 3, "上半年": 6, "前三季度": 9}


def report_period(title: str) -> str | None:
    """'2026年10月金融统计数据报告' -> '2026-10'; quarter wordings map to their last month; the bare yearly report to December."""
    match = _TITLE_RE.search(title)
    if not match:
        return None
    month = int(match[2]) if match[2] else _QUARTER_MONTH.get(match[3] or "", 12)
    if not 1 <= month <= 12:
        return None
    return f"{match[1]}-{month:02d}"


def list_reports(page: str) -> list[ReportLink]:
    """Report links on the list page, newest first, one per period."""
    found: dict[str, ReportLink] = {}
    for match in re.finditer(r'<a\b[^>]*?href="([^"]+)"[^>]*?title="([^"]*金融统计数据报告[^"]*)"', page):
        path, title = match[1], htmllib.unescape(match[2]).strip()
        period = report_period(title)
        if period and path.startswith("/") and period not in found:
            found[period] = ReportLink(title, path, period)
    return sorted(found.values(), key=lambda link: link.period, reverse=True)


def extract_report(page: str) -> str:
    """Page HTML -> 'title\\npublished\\nbody' text (the format the parser and fixtures use)."""
    title_match = re.search(r"<title>\s*([^<]*?)\s*</title>", page)
    time_match = re.search(r'id="shijian">\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})', page)
    start = page.find('id="zoom"')
    if not title_match or not time_match or start < 0:
        raise PbocParseError("page_layout_changed")
    end = page.find("</div>", start)
    body = page[page.find(">", start) + 1 : end if end > 0 else None]
    body = re.sub(r"</(p|tr|td|th|li|div)>|<br\s*/?>", "\n", body)
    body = htmllib.unescape(re.sub(r"<[^>]+>", "", body)).replace("\xa0", " ")
    lines = [line.strip() for line in body.splitlines()]
    text = "\n".join(line for line in lines if line)
    if not text:
        raise PbocParseError("page_layout_changed")
    return f"{htmllib.unescape(title_match[1]).strip()}\n{time_match[1]}\n{text}"


# --------------------------------------------------------------------------- parsing
_NUM = r"(\d+(?:\.\d+)?)"
_AMT = rf"{_NUM}(万亿|亿)元"
_COMPONENTS: list[tuple[str, str, str, str]] = [
    # key, stock label, flow label, display name
    ("loan_rmb", "对实体经济发放的人民币贷款余额", "对实体经济发放的人民币贷款", "人民币贷款"),
    ("loan_fx", "对实体经济发放的外币贷款折合人民币余额", "对实体经济发放的外币贷款折合人民币", "外币贷款"),
    ("entrust", "委托贷款余额", "委托贷款", "委托贷款"),
    ("trust", "信托贷款余额", "信托贷款", "信托贷款"),
    ("bill", "未贴现的银行承兑汇票余额", "未贴现的银行承兑汇票", "未贴现银行承兑汇票"),
    ("corp_bond", "企业债券余额", "企业债券", "企业债券"),
    ("gov_bond", "政府债券余额", "政府债券", "政府债券"),
    ("equity", "非金融企业境内股票余额", "非金融企业境内股票", "非金融企业境内股票"),
]
_STOCK_UNIT = "亿元"


def _to_100m(number: str, scale: str) -> float:
    value = float(number)
    return round(value * 10000, 4) if scale == "万亿" else value


def _split_sections(text: str) -> dict[str, str]:
    marks = list(re.finditer(r"^([一二三四五六七])、", text, re.M))
    sections: dict[str, str] = {}
    for index, mark in enumerate(marks):
        end = marks[index + 1].start() if index + 1 < len(marks) else len(text)
        sections.setdefault(mark[1], text[mark.start() : end].replace("\n", ""))
    return sections


def _sign(word: str) -> int:
    return -1 if word in ("减少", "下降", "少增", "多减", "少", "净偿还") else 1


def _need(pattern: str, text: str, what: str) -> re.Match[str]:
    match = re.search(pattern, text)
    if not match:
        raise PbocParseError(f"missing:{what}")
    return match


def parse_report(text: str) -> ParsedReport:
    parts = text.split("\n", 2)
    if len(parts) < 3:
        raise PbocParseError("empty_report")
    title, stamp, body = parts[0].strip(), parts[1].strip(), parts[2]
    period = report_period(title)
    if period is None:
        raise PbocParseError("unknown_title")
    published = None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", stamp):
        published = stamp.replace(" ", "T") + CST
    body = re.sub(r"(?<=[元%]),", "，", body).replace("同比持平", "同比增长0%")
    sections = _split_sections(body)
    for needed in ("一", "二", "三"):
        if needed not in sections:
            raise PbocParseError(f"missing_section:{needed}")
    obs: list[Obs] = []

    def add(key: str, value: float, unit: str, label: str) -> None:
        obs.append(Obs(period, key, value, unit, label))

    stock, flow, money = sections["一"], sections["二"], sections["三"]

    match = _need(rf"社会融资规模存量为{_AMT}，同比(增长|下降){_NUM}%", stock, "sf_stock")
    add("sf_stock", _to_100m(match[1], match[2]), "亿元", "社会融资规模存量")
    add("sf_stock_yoy", _sign(match[3]) * float(match[4]), "%", "社会融资规模存量同比")
    for key, stock_label, flow_label, name in _COMPONENTS:
        match = _need(rf"{stock_label}(?:为)?{_AMT}，同比(增长|下降){_NUM}%", stock, f"stock:{key}")
        add(f"sf_stock_{key}", _to_100m(match[1], match[2]), "亿元", f"{name}余额")
        add(f"sf_stock_{key}_yoy", _sign(match[3]) * float(match[4]), "%", f"{name}余额同比")

    match = _need(rf"社会融资规模增量(?:累计)?为{_AMT}，比上年(?:同期)?(多|少){_AMT}", flow, "sf_flow")
    add("sf_flow_ytd", _to_100m(match[1], match[2]), "亿元", "社会融资规模增量（年内累计）")
    add("sf_flow_ytd_vs_prior", _sign(match[3]) * _to_100m(match[4], match[5]), "亿元", "社会融资规模增量同比差额")
    for key, _stock_label, flow_label, name in _COMPONENTS:
        match = _need(
            rf"{flow_label}(增加|减少|净融资|融资){_AMT}，同比(多增|少增|多减|少减|多|少){_AMT}", flow, f"flow:{key}"
        )
        amount = _to_100m(match[2], match[3]) * (-1 if match[1] == "减少" else 1)
        add(f"sf_flow_ytd_{key}", amount, "亿元", f"{name}增量（年内累计）")
        add(f"sf_flow_ytd_{key}_vs_prior", _sign(match[4]) * _to_100m(match[5], match[6]), "亿元", f"{name}增量同比差额")

    for key, label, name in (("m2", r"广义货币[(（]M2[)）]", "M2"), ("m1", r"狭义货币[(（]M1[)）]", "M1"),
                             ("m0", r"流通中货币[(（]M0[)）]", "M0")):
        match = _need(rf"{label}余额{_AMT}，同比(增长|下降){_NUM}%", money, key)
        add(f"{key}_balance", _to_100m(match[1], match[2]), "亿元", f"{name}余额")
        add(f"{key}_yoy", _sign(match[3]) * float(match[4]), "%", f"{name}同比")

    rest = "\n".join(body for key, body in sections.items() if key in ("四", "五"))
    for key, label, name in (("deposit_rmb", "人民币存款", "人民币存款"), ("loan_rmb_all", "人民币贷款", "人民币贷款")):
        match = _need(rf"月末{label}余额{_AMT}，同比(增长|下降){_NUM}%", rest, f"{key}_balance")
        add(f"{key}_balance", _to_100m(match[1], match[2]), "亿元", f"{name}余额")
        add(f"{key}_yoy", _sign(match[3]) * float(match[4]), "%", f"{name}余额同比")
        match = _need(rf"{label}(增加|减少){_AMT}。(?:其中|分部门)", rest, f"{key}_ytd")
        add(f"{key}_ytd", _to_100m(match[2], match[3]) * (-1 if match[1] == "减少" else 1), "亿元", f"{name}增量（年内累计）")

    return ParsedReport(title, period, published, obs)


# --------------------------------------------------------------------------- collection
Get = Callable[[str, str], str]
INDICATOR_ID = "social_financing"
MAX_REPORTS_PER_RUN = 14


def collect(store: MacroStore, get: Get, *, now: datetime) -> dict[str, int]:
    """Fetch the report list, then every report whose period is not stored yet (newest first, bounded)."""
    links = list_reports(get(HOST, LIST_PATH))
    if not links:
        raise PbocParseError("empty_list")
    have = store.periods(INDICATOR_ID)
    backfill = not have
    todo = [link for link in links if link.period not in have][:MAX_REPORTS_PER_RUN]
    totals = {"inserted": 0, "revised": 0, "unchanged": 0}
    for link in reversed(todo):
        parsed = parse_report(extract_report(get(HOST, link.path)))
        if parsed.period != link.period:
            raise PbocParseError("period_mismatch")
        counts = store.put_observations(
            INDICATOR_ID, "月", parsed.observations, observed_at=now,
            published_at={parsed.period: parsed.published_at} if parsed.published_at else None,
            published_basis="official", backfill=backfill,
        )
        store.put_release(INDICATOR_ID, parsed.period, PUBLISHER, parsed.title,
                          f"https://{HOST}{link.path}", parsed.published_at)
        for key in totals:
            totals[key] += counts[key]
    return totals
