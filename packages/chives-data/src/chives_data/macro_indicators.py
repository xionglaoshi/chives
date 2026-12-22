"""Registry of the structured macro indicators the collector keeps in the observation store.

Each indicator names one AKShare entry point, the whitelisted host whose rate limit it
shares, how to build its arguments, and a pure parser turning the returned records into
normalized `Obs` rows. Nothing here is visible to tool callers except the indicator ids,
Chinese names, field names and notes (which must stay free of implementation words).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Callable

from .macro_store import Obs
from .market_sources import _number

EM_DC = "datacenter-web.eastmoney.com"
EM_DC2 = "datacenter.eastmoney.com"
CHINAMONEY = "www.chinamoney.com.cn"
CHINABOND = "yield.chinabond.com.cn"
SAFE = "www.safe.gov.cn"
STATS_DATA = "data.stats.gov.cn"
JIN10 = "datacenter.jin10.com"
SINA_FIN = "finance.sina.com.cn"
CNINFO = "webapi.cninfo.com.cn"

Record = dict[str, Any]


@dataclass(frozen=True)
class Spec:
    id: str
    name: str
    frequency: str  # 日 / 月 / 季 / 事件
    host: str
    func: str
    parse: Callable[[list[Record]], list[Obs]]
    note: str
    args: Callable[[date, bool], dict[str, Any]] = lambda today, backfill: {}
    layout: str = "wide"  # wide: one record per period, series as fields; events: one record per event
    default_limit: int = 12
    max_limit: int = 120
    cumulative: Callable[[str], bool] | None = None  # series keys holding year-to-date amounts (single-period values can be derived)
    custom: str | None = None  # name of a dedicated collector instead of an AKShare call
    typical_lag_days: int = 0  # expected delay between period end and publication, informational


# --------------------------------------------------------------------------- cumulative series
_RE_STOCK_LIKE = ("construction_area", "unsold_area")  # levels, not flows: differencing them means nothing


def _is_amount_ytd_sf(key: str) -> bool:
    return (key.startswith("sf_flow_ytd") and not key.endswith(("_vs_prior", "_yoy"))) or key in ("loan_rmb_all_ytd", "deposit_rmb_ytd")


def _is_amount_ytd_re(key: str) -> bool:
    return not key.endswith("_yoy") and not key.startswith(_RE_STOCK_LIKE)


def _is_amount_ytd_income(key: str) -> bool:
    return not key.endswith(("_yoy", "_yoy_real")) and not key.startswith("income_median")


# --------------------------------------------------------------------------- helpers
def _num(value: Any) -> float | None:
    return _number(value)


def _day(value: Any) -> str | None:
    text = str(value or "").strip()
    match = re.match(r"(\d{4})-(\d{2})-(\d{2})", text)
    if match:
        return f"{match[1]}-{match[2]}-{match[3]}"
    match = re.match(r"(\d{4})年(\d{1,2})月(\d{1,2})日", text)
    if match:
        return f"{match[1]}-{int(match[2]):02d}-{int(match[3]):02d}"
    return None


def _cn_month(value: Any) -> str | None:
    match = re.match(r"\s*(\d{4})年(\d{1,2})月", str(value or ""))
    return f"{match[1]}-{int(match[2]):02d}" if match else None


def _ym6(value: Any) -> str | None:
    match = re.match(r"\s*(\d{4})(\d{2})\s*$", str(value or ""))
    return f"{match[1]}-{match[2]}" if match else None


def _dot_month(value: Any) -> str | None:
    match = re.match(r"\s*(\d{4})\.(\d{1,2})\s*$", str(value or ""))
    return f"{match[1]}-{int(match[2]):02d}" if match else None


def _cn_quarter(value: Any) -> str | None:
    """'2026年第1-3季度' -> '2026Q3' (cumulative through the quarter)."""
    match = re.match(r"\s*(\d{4})年第(\d)(?:-(\d))?季度", str(value or ""))
    if not match:
        return None
    return f"{match[1]}Q{match[3] or match[2]}"


def _since(period: str | None, floor: str) -> bool:
    return period is not None and period >= floor


def _wide(records: list[Record], period_of: Callable[[Record], str | None], columns: dict[str, tuple[str, str]],
          *, floor: str = "0000") -> list[Obs]:
    """columns: series_key -> (source column, unit)."""
    out: list[Obs] = []
    for record in records:
        period = period_of(record)
        if not _since(period, floor):
            continue
        for key, (column, unit) in columns.items():
            if column in record:
                out.append(Obs(period, key, _num(record[column]), unit))
    return out


# --------------------------------------------------------------------------- parsers
def parse_lpr(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _day(r.get("日期")),
        {
            "lpr_1y_pct": ("1年期LPR", "pct"),
            "lpr_5y_pct": ("5年期以上LPR", "pct"),
            "benchmark_loan_short_pct": ("短期贷款利率", "pct"),
            "benchmark_loan_mid_long_pct": ("中长期贷款利率", "pct"),
        },
        floor="2015-01-01",
    )


def parse_rrr(records: list[Record]) -> list[Obs]:
    out: list[Obs] = []
    for record in records:
        period = _day(record.get("生效时间"))
        if period is None:
            continue
        announced = _day(record.get("公布时间"))
        for key, column in (
            ("large_after_pct", "大型金融机构-调整后"),
            ("large_change_pct", "大型金融机构-调整幅度"),
            ("small_after_pct", "中小金融机构-调整后"),
            ("small_change_pct", "中小金融机构-调整幅度"),
        ):
            if column in record:
                out.append(Obs(period, key, _num(record[column]), "pct", label=f"公布日 {announced}" if announced else None))
    return out


_SHIBOR_TERMS = {"on": "O/N", "1w": "1W", "2w": "2W", "1m": "1M", "3m": "3M", "6m": "6M", "9m": "9M", "1y": "1Y"}


def parse_shibor(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _day(r.get("日期")),
        {f"shibor_{key}_pct": (f"{term}-定价", "pct") for key, term in _SHIBOR_TERMS.items()},
        floor="2015-01-01",
    )


def parse_repo(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _day(r.get("date")),
        {f"{name.lower()}_pct": (name, "pct") for name in ("FR001", "FR007", "FR014", "FDR001", "FDR007", "FDR014")},
    )


_YIELD_TERMS = {"3m": "3月", "6m": "6月", "1y": "1年", "3y": "3年", "5y": "5年", "7y": "7年", "10y": "10年", "30y": "30年"}


def parse_yield_curve(records: list[Record]) -> list[Obs]:
    rows = [r for r in records if str(r.get("曲线名称", "")).strip() == "中债国债收益率曲线"]
    return _wide(
        rows,
        lambda r: _day(r.get("日期")),
        {f"cgb_{key}_pct": (column, "pct") for key, column in _YIELD_TERMS.items()},
    )


_FX_DIRECT = {  # published as CNY per 100 units of foreign currency
    "usd": "美元", "eur": "欧元", "jpy": "日元", "hkd": "港元", "gbp": "英镑", "aud": "澳元",
    "nzd": "新西兰元", "sgd": "新加坡元", "chf": "瑞士法郎", "cad": "加元", "mop": "澳门元",
}
_FX_INVERSE = {  # published as foreign units per 100 CNY
    "myr": "林吉特", "rub": "卢布", "zar": "兰特", "krw": "韩元",
}


def parse_fx_central_parity(records: list[Record]) -> list[Obs]:
    columns = {f"cny_per_100_{key}": (column, "cny_per_100_foreign") for key, column in _FX_DIRECT.items()}
    columns.update({f"foreign_per_100_cny_{key}": (column, "foreign_per_100_cny") for key, column in _FX_INVERSE.items()})
    return _wide(records, lambda r: _day(r.get("日期")), columns, floor="2021-01-01")


def parse_fx_reserves(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _cn_month(r.get("月份")),
        {
            "fx_reserves_100m_usd": ("国家外汇储备-数值", "100m_usd"),
            "fx_reserves_yoy_pct": ("国家外汇储备-同比", "pct"),
            "fx_reserves_mom_pct": ("国家外汇储备-环比", "pct"),
            "gold_reserves_100m_usd": ("黄金储备-数值", "100m_usd"),
            "gold_reserves_yoy_pct": ("黄金储备-同比", "pct"),
            "gold_reserves_mom_pct": ("黄金储备-环比", "pct"),
        },
        floor="2015-01",
    )


def parse_central_bank_balance(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _dot_month(r.get("统计时间")),
        {
            "foreign_assets_100m_yuan": ("国外资产", "100m_yuan"),
            "forex_assets_100m_yuan": ("外汇", "100m_yuan"),
            "monetary_gold_100m_yuan": ("货币黄金", "100m_yuan"),
            "claims_on_government_100m_yuan": ("对政府债权", "100m_yuan"),
            "claims_on_depository_100m_yuan": ("对其他存款性公司债权", "100m_yuan"),
            "claims_on_other_financial_100m_yuan": ("对其他金融性公司债权", "100m_yuan"),
        },
        floor="2015-01",
    )


_UNEMPLOYMENT_ITEMS = (
    ("全国城镇调查失业率", "surveyed_national_pct"),
    ("全国城镇本地户籍劳动力失业率", "surveyed_local_hukou_pct"),
    ("全国城镇外来户籍劳动力失业率", "surveyed_migrant_hukou_pct"),
    ("全国城镇外来农业户籍劳动力失业率", "surveyed_migrant_agri_hukou_pct"),
    ("31个大城市城镇调查失业率", "surveyed_31_cities_pct"),
    ("全国城镇25—59岁劳动力失业率", "surveyed_age_25_59_pct"),
)


def parse_unemployment(records: list[Record]) -> list[Obs]:
    out: list[Obs] = []
    lookup = {name: key for name, key in _UNEMPLOYMENT_ITEMS}
    for record in records:
        period = _ym6(record.get("date"))
        key = lookup.get(str(record.get("item", "")).strip())
        if period is None or key is None:
            continue
        out.append(Obs(period, key, _num(record.get("value")), "pct"))
    return out


def parse_fiscal_revenue(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _cn_month(r.get("月份")),
        {
            "month_100m_yuan": ("当月", "100m_yuan"),
            "month_yoy_pct": ("当月-同比增长", "pct"),
            "month_mom_pct": ("当月-环比增长", "pct"),
            "ytd_100m_yuan": ("累计", "100m_yuan"),
            "ytd_yoy_pct": ("累计-同比增长", "pct"),
        },
        floor="2015-01",
    )


def parse_tax_receipts(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _cn_quarter(r.get("季度")),
        {
            "ytd_100m_yuan": ("税收收入合计", "100m_yuan"),
            "ytd_yoy_pct": ("较上年同期", "pct"),
            "qoq_pct": ("季度环比", "pct"),
        },
        floor="2015Q1",
    )


def parse_consumer_confidence(records: list[Record]) -> list[Obs]:
    return _wide(
        records,
        lambda r: _cn_month(r.get("月份")),
        {
            "confidence_index": ("消费者信心指数-指数值", "index"),
            "confidence_yoy_pct": ("消费者信心指数-同比增长", "pct"),
            "confidence_mom_pct": ("消费者信心指数-环比增长", "pct"),
            "satisfaction_index": ("消费者满意指数-指数值", "index"),
            "expectation_index": ("消费者预期指数-指数值", "index"),
        },
        floor="2015-01",
    )


def parse_house_price(records: list[Record]) -> list[Obs]:
    out: list[Obs] = []
    columns = {
        "new_yoy_index": "新建商品住宅价格指数-同比",
        "new_mom_index": "新建商品住宅价格指数-环比",
        "used_yoy_index": "二手住宅价格指数-同比",
        "used_mom_index": "二手住宅价格指数-环比",
    }
    for record in records:
        day = _day(record.get("日期"))
        city = str(record.get("城市", "")).strip()
        if day is None or not city:
            continue
        period = day[:7]
        if period < "2015-01":
            continue
        for key, column in columns.items():
            if column in record:
                out.append(Obs(period, f"{city}.{key}", _num(record[column]), "index"))
    return out


def _issuance(records: list[Record]) -> list[Obs]:
    out: list[Obs] = []
    for record in records:
        period = _day(record.get("发行起始日"))
        code = str(record.get("债券代码", "")).strip()
        if period is None or not code:
            continue
        name = str(record.get("债券简称", "")).strip() or None
        out.append(Obs(period, code, _num(record.get("实际发行总量")), "100m_yuan", label=name))
    return out


# --------------------------------------------------------------------------- argument builders
def _ymd(value: date) -> str:
    return value.strftime("%Y%m%d")


def _range_args(backfill_days: int, incremental_days: int) -> Callable[[date, bool], dict[str, Any]]:
    def build(today: date, backfill: bool) -> dict[str, Any]:
        days = backfill_days if backfill else incremental_days
        return {"start_date": _ymd(today - timedelta(days=days)), "end_date": _ymd(today)}

    return build


# --------------------------------------------------------------------------- registry
_NOTE_RATES = "利率单位为百分数；"

SPECS: dict[str, Spec] = {
    spec.id: spec
    for spec in (
        Spec("lpr", "贷款市场报价利率", "月", EM_DC, "interest_rate_lpr_em", parse_lpr,
             _NOTE_RATES + "字段 lpr_* 为 1 年期、5 年期以上 LPR；benchmark_* 为央行基准贷款利率（2019 年改革前使用）",
             default_limit=12, max_limit=120),
        Spec("rrr", "存款准备金率调整", "事件", EM_DC, "macro_china_reserve_requirement_ratio", parse_rrr,
             "每个生效日一条调整记录；after 为调整后的准备金率、change 为调整幅度（百分点）；标签给出公布日",
             default_limit=10, max_limit=60),
        Spec("shibor", "Shibor 人民币", "日", JIN10, "interest_rate_shibor_js", parse_shibor,
             _NOTE_RATES + "各期限定价；日频，取最近交易日", default_limit=30, max_limit=250),
        Spec("repo_rate", "银行间回购定盘利率", "日", CHINAMONEY, "interest_rate_repo_hist_cm", parse_repo,
             _NOTE_RATES + "FR 为回购定盘利率、FDR 为存款类机构回购定盘利率；数字为期限天数",
             args=_range_args(90, 20), default_limit=30, max_limit=250),
        Spec("yield_curve", "中债国债收益率曲线", "日", CHINABOND, "bond_china_yield", parse_yield_curve,
             _NOTE_RATES + "cgb_N 为国债 N 期限到期收益率；日频", args=_range_args(300, 20),
             default_limit=30, max_limit=250),
        Spec("fx_central_parity", "人民币汇率中间价", "日", SAFE, "fx_central_parity_safe", parse_fx_central_parity,
             "cny_per_100_* 为 100 单位外币折合人民币元；foreign_per_100_cny_* 为 100 元人民币折合外币单位；日频",
             default_limit=30, max_limit=250),
        Spec("fx_reserves", "外汇储备与黄金储备", "月", EM_DC, "macro_china_fx_gold_em", parse_fx_reserves,
             "金额单位亿美元，期末余额；同比、环比为百分数", default_limit=12, max_limit=120, typical_lag_days=7),
        Spec("central_bank_balance", "央行资产负债表", "月", SINA_FIN, "macro_china_central_bank_balance",
             parse_central_bank_balance, "金额单位亿元，期末余额；仅保留主要资产项", default_limit=12, max_limit=120,
             typical_lag_days=20),
        Spec("unemployment", "城镇调查失业率", "月", STATS_DATA, "macro_china_urban_unemployment", parse_unemployment,
             "百分数；surveyed_national 为全国城镇调查失业率，其余为分户籍、年龄、31 个大城市口径",
             default_limit=12, max_limit=120, typical_lag_days=15),
        Spec("fiscal_revenue", "全国一般公共预算收入", "月", EM_DC, "macro_china_fiscal_revenue", parse_fiscal_revenue,
             "金额单位亿元；month 为当月，ytd 为 1 月至当月累计；同比、环比为百分数", default_limit=12,
             max_limit=120, typical_lag_days=15),
        Spec("tax_receipts", "全国税收收入", "季", EM_DC, "macro_china_national_tax_receipts", parse_tax_receipts,
             "金额单位亿元；期间为 1 月至季末累计（Q3 即前三季度）", default_limit=8, max_limit=40, typical_lag_days=20),
        Spec("consumer_confidence", "消费者信心指数", "月", EM_DC, "macro_china_consumer_confidence",
             parse_consumer_confidence, "指数以 100 为中性；同比、环比为百分数", default_limit=12, max_limit=120,
             typical_lag_days=20),
        Spec("house_price_70", "70 个大中城市住宅价格指数", "月", EM_DC, "macro_china_new_house_price", parse_house_price,
             "字段名为 城市.指标；new 为新建商品住宅、used 为二手住宅；yoy 以上年同月=100、mom 以上月=100；"
             "上游目前只提供部分城市", default_limit=12, max_limit=120, typical_lag_days=15),
        Spec("treasury_issuance", "国债发行", "事件", CNINFO, "bond_treasury_issue_cninfo", _issuance,
             "发行起始日为期间；金额为实际发行总量（亿元）；同一只债券在不同交易场所可能各有一条代码，汇总前请按简称去重",
             args=_range_args(120, 30), layout="events", default_limit=20, max_limit=200),
        Spec("local_bond_issuance", "地方政府债发行", "事件", CNINFO, "bond_local_government_issue_cninfo", _issuance,
             "发行起始日为期间；金额为实际发行总量（亿元）；同一只债券在不同交易场所可能各有一条代码，汇总前请按简称去重",
             args=_range_args(60, 20), layout="events", default_limit=50, max_limit=500),
        Spec("social_financing", "社会融资规模与金融统计", "月", "www.pbc.gov.cn", "", lambda records: [],
             "中国人民银行《金融统计数据报告》逐期解析；金额单位亿元、增速与占比为百分数；"
             "sf_stock_* 为期末存量及同比，sf_flow_ytd_* 为年内累计增量（1 月即当月，其余期间为 1 月至当期累计）及同比差额"
             "（正为多增/多、负为少增/少）；m0/m1/m2 为余额及同比；deposit_rmb_*、loan_rmb_all_* 为人民币存贷款余额与年内增量。"
             "季末月份（3/6/9/12）对应一季度、上半年、前三季度、全年报告；官方数据为初步数；报告里以“万亿元”披露的金额只精确到 100 亿元（折算成亿元后末两位为 0），由它们相减得到的单月值误差可达 100–200 亿元",
             cumulative=_is_amount_ytd_sf, custom="pboc", default_limit=12, max_limit=60, typical_lag_days=15),
        Spec("real_estate", "全国房地产市场基本情况", "月", "www.stats.gov.cn", "", lambda records: [],
             "国家统计局月度发布，数值均为 1 月至当月累计（待售面积为期末值），period 为累计截止月；"
             "字段 *_yoy 为官方按可比口径给出的同比（%），不是由绝对量自行相除；金额亿元、面积万平方米；"
             "_res 为住宅、_office 为办公楼、_commercial 为商业营业用房；funds_* 为开发企业到位资金分项；"
             "二手房网签面积在部分早期报告（如 2026 年 1—3 月）中没有，对应期为空；1 月不单独发布，1—2 月合并",
             cumulative=_is_amount_ytd_re, custom="real_estate", default_limit=12, max_limit=60, typical_lag_days=16),
        Spec("household_income", "居民收入和消费支出", "季", "www.stats.gov.cn", "", lambda records: [],
             "国家统计局季度发布（一季度、上半年、前三季度、全年），人均数值为年内累计，元；"
             "period 为累计截止月（03/06/09/12）；*_yoy 为名义同比、*_yoy_real 为扣除价格因素的实际同比（%，仅部分项目给出）；"
             "income 为人均可支配收入，income_median 为中位数，consumption 为人均消费支出；"
             "_urban/_rural 为城镇/农村，_wage/_business/_property/_transfer 为收入来源，其余为消费类别",
             cumulative=_is_amount_ytd_income, custom="household_income", default_limit=8, max_limit=40, typical_lag_days=20),
        Spec("balance_of_payments", "国际收支平衡表", "季", "www.safe.gov.cn", "", lambda records: [],
             "国家外汇管理局季度发布，period 如 2026Q3；字段名为 项目编码_币种，币种 cny=亿元、usd=亿美元、sdr=亿SDR；"
             "编码：1 经常账户（1.A 货物和服务、1.A.a 货物、1.A.b 服务、1.B 初次收入、1.C 二次收入）、"
             "2 资本和金融账户（2.1 资本账户、2.2 金融账户、2.2.2 储备资产）；后缀 _credit 贷方、_debit 借方（均为带符号数）、"
             "_asset 资产、_liability 负债；前缀 ytd_ 为年内累计，其余为当季。顺差为正、逆差为负；"
             "首次发布为初步数，之后会发布修订后的概览表（项目较少），同一统计期被修订的字段记为修订，只在初步数里有的明细保留初步数值；"
             "净误差与遗漏官方不公布数值，不出现",
             custom="balance_of_payments", default_limit=8, max_limit=40, typical_lag_days=45),
        Spec("bop_goods_services", "国际收支货物和服务贸易（月度）", "月", "www.safe.gov.cn", "", lambda records: [],
             "国家外汇管理局月度初步数；字段名为 项目编码_币种，cny=亿元（由美元数按月均中间价折算）、usd=亿美元；"
             "编码：0 货物和服务贸易差额、1 货物贸易差额、2 服务贸易差额、2.1—2.12 服务分项差额；"
             "后缀 _credit 为出口（贷方）、_debit 为进口（借方，负数）；月度初步数可能与季度平衡表不一致；"
             "货物口径与海关统计不同（所有权转移、离岸价）",
             custom="bop_goods_services", default_limit=12, max_limit=60, typical_lag_days=27),
    )
}

LEGACY_INDICATORS: dict[str, tuple[str, str]] = {
    "cpi": ("居民消费价格指数", "月"),
    "ppi": ("工业生产者出厂价格指数", "月"),
    "pmi": ("采购经理指数", "月"),
    "gdp": ("国内生产总值", "季"),
    "money_supply": ("货币供应量 M0/M1/M2", "月"),
    "new_loans": ("社融口径人民币贷款", "月"),
    "industrial_output": ("规模以上工业增加值", "月"),
    "retail_sales": ("社会消费品零售总额", "月"),
    "fixed_investment": ("固定资产投资", "月"),
    "trade": ("进出口（美元口径）", "月"),
}


def period_as_of(period: str) -> str:
    """ISO timestamp for a period string: day -> that day, month -> 1st, quarter -> first day of its last month."""
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", period):
        return f"{period}T00:00:00+08:00"
    if re.fullmatch(r"\d{4}-\d{2}", period):
        return f"{period}-01T00:00:00+08:00"
    match = re.fullmatch(r"(\d{4})Q([1-4])", period)
    if match:
        return f"{match[1]}-{int(match[2]) * 3:02d}-01T00:00:00+08:00"
    return f"{period}T00:00:00+08:00"
