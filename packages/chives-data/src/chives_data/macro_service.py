"""Monthly China macro indicators (CPI, PPI, PMI, GDP, money supply, ...)."""

from __future__ import annotations

from datetime import date, datetime, time as dtime
from typing import Any

from . import config
from .envelope import basis, envelope, missing, now_iso
from .macro_policy import SCHEDULE_INDICATORS
from .macro_indicators import LEGACY_INDICATORS, SPECS, Spec, period_as_of
from .macro_store import MacroStore, StoredRow
from .market_sources import _number
from .market_service import MarketError, _int_arg, _str_arg

MACRO_TTL = 6 * 3600.0
MACRO_FALLBACK = 24 * 3600.0

# indicator -> (report, [(output field, upstream column)], note)
INDICATORS: dict[str, tuple[str, list[tuple[str, str]], str]] = {
    "cpi": (
        "RPT_ECONOMY_CPI",
        [
            ("national_yoy_pct", "NATIONAL_SAME"),
            ("national_mom_pct", "NATIONAL_SEQUENTIAL"),
            ("national_index", "NATIONAL_BASE"),
            ("national_ytd_index", "NATIONAL_ACCUMULATE"),
            ("city_yoy_pct", "CITY_SAME"),
            ("rural_yoy_pct", "RURAL_SAME"),
        ],
        "居民消费价格指数；index 以上年同期=100，yoy 为同比百分数，mom 为环比百分数",
    ),
    "ppi": (
        "RPT_ECONOMY_PPI",
        [("yoy_pct", "BASE_SAME"), ("index", "BASE"), ("ytd_index", "BASE_ACCUMULATE")],
        "工业生产者出厂价格指数；index 以上年同期=100",
    ),
    "pmi": (
        "RPT_ECONOMY_PMI",
        [
            ("manufacturing_pmi", "MAKE_INDEX"),
            ("manufacturing_change_pct", "MAKE_SAME"),
            ("non_manufacturing_pmi", "NMAKE_INDEX"),
            ("non_manufacturing_change_pct", "NMAKE_SAME"),
        ],
        "采购经理指数，50 为荣枯线；change_pct 为指数相对上年同月的变化百分数",
    ),
    "gdp": (
        "RPT_ECONOMY_GDP",
        [
            ("gdp_100m_yuan", "DOMESTICL_PRODUCT_BASE"),
            ("gdp_yoy_pct", "SUM_SAME"),
            ("primary_100m_yuan", "FIRST_PRODUCT_BASE"),
            ("primary_yoy_pct", "FIRST_SAME"),
            ("secondary_100m_yuan", "SECOND_PRODUCT_BASE"),
            ("secondary_yoy_pct", "SECOND_SAME"),
            ("tertiary_100m_yuan", "THIRD_PRODUCT_BASE"),
            ("tertiary_yoy_pct", "THIRD_SAME"),
        ],
        "季度累计值，金额单位亿元；period 形如“2026年第1-3季度”",
    ),
    "money_supply": (
        "RPT_ECONOMY_CURRENCY_SUPPLY",
        [
            ("m2_100m_yuan", "BASIC_CURRENCY"),
            ("m2_yoy_pct", "BASIC_CURRENCY_SAME"),
            ("m2_mom_pct", "BASIC_CURRENCY_SEQUENTIAL"),
            ("m1_100m_yuan", "CURRENCY"),
            ("m1_yoy_pct", "CURRENCY_SAME"),
            ("m1_mom_pct", "CURRENCY_SEQUENTIAL"),
            ("m0_100m_yuan", "FREE_CASH"),
            ("m0_yoy_pct", "FREE_CASH_SAME"),
            ("m0_mom_pct", "FREE_CASH_SEQUENTIAL"),
        ],
        "货币供应量，金额单位亿元，期末余额",
    ),
    "new_loans": (
        "RPT_ECONOMY_RMB_LOAN",
        [
            ("new_loans_100m_yuan", "RMB_LOAN"),
            ("yoy_change_pct", "RMB_LOAN_SAME"),
            ("mom_change_pct", "RMB_LOAN_SEQUENTIAL"),
            ("ytd_100m_yuan", "RMB_LOAN_ACCUMULATE"),
            ("ytd_yoy_change_pct", "LOAN_ACCUMULATE_SAME"),
        ],
        "社会融资规模口径的人民币贷款（对实体经济发放的人民币贷款），金额单位亿元；不等于央行月报“人民币贷款增加”（金融机构口径，数值更大，见 social_financing 的 loan_rmb_all_ytd）；单月金额由累计相减得到；基数为负时同比变化百分数失真，请看金额",
    ),
    "industrial_output": (
        "RPT_ECONOMY_INDUS_GROW",
        [("value_added_yoy_pct", "BASE_SAME"), ("ytd_value_added_yoy_pct", "BASE_ACCUMULATE")],
        "规模以上工业增加值同比增速（百分数）",
    ),
    "retail_sales": (
        "RPT_ECONOMY_TOTAL_RETAIL",
        [
            ("retail_100m_yuan", "RETAIL_TOTAL"),
            ("yoy_pct", "RETAIL_TOTAL_SAME"),
            ("mom_pct", "RETAIL_TOTAL_SEQUENTIAL"),
            ("ytd_100m_yuan", "RETAIL_TOTAL_ACCUMULATE"),
            ("ytd_yoy_pct", "RETAIL_ACCUMULATE_SAME"),
        ],
        "社会消费品零售总额，金额单位亿元；mom_pct 是本月金额相对上月金额的变化（未做季节调整），不是统计局发布的季节调整后环比，不要与官方环比混用；同比与累计同比是官方口径",
    ),
    "fixed_investment": (
        "RPT_ECONOMY_ASSET_INVEST",
        [
            ("month_100m_yuan", "BASE"),
            ("month_yoy_pct", "BASE_SAME"),
            ("month_mom_pct", "BASE_SEQUENTIAL"),
            ("ytd_100m_yuan", "BASE_ACCUMULATE"),
        ],
        "固定资产投资（不含农户），金额单位亿元；ytd 为官方累计值，month_* 单月金额与环比由累计值推算，不是官方数字",
    ),
    "trade": (
        "RPT_ECONOMY_CUSTOMS",
        [
            ("exports_thousand_usd", "EXIT_BASE"),
            ("exports_yoy_pct", "EXIT_BASE_SAME"),
            ("exports_mom_pct", "EXIT_BASE_SEQUENTIAL"),
            ("imports_thousand_usd", "IMPORT_BASE"),
            ("imports_yoy_pct", "IMPORT_BASE_SAME"),
            ("imports_mom_pct", "IMPORT_BASE_SEQUENTIAL"),
            ("exports_ytd_thousand_usd", "EXIT_ACCUMULATE"),
            ("exports_ytd_yoy_pct", "EXIT_ACCUMULATE_SAME"),
            ("imports_ytd_thousand_usd", "IMPORT_ACCUMULATE"),
            ("imports_ytd_yoy_pct", "IMPORT_ACCUMULATE_SAME"),
        ],
        "进出口金额，原表单位为千美元",
    ),
}


class MacroTools:
    def __init__(self, service: Any, sources: Any, store: MacroStore | None = None) -> None:
        self.service = service
        self.sources = sources
        self.store = store or MacroStore()

    def market_macro(self, args: dict[str, Any]) -> dict[str, Any]:
        choices = tuple(INDICATORS) + tuple(SPECS)
        indicator = _str_arg(args, "indicator", choices, None)
        if indicator is None:
            return self._catalog()
        if indicator in SPECS:
            return self._from_store(SPECS[indicator], args)
        if args.get("as_of_visible") is not None or args.get("series") is not None:
            raise MarketError("该按需指标没有历史可见版本或字段筛选能力")
        limit = _int_arg(args, "limit", 1, 120, 12)
        key = f"market_macro|{indicator}|{limit}"
        return self.service._cached(  # noqa: SLF001
            key, MACRO_TTL, MACRO_FALLBACK, lambda: self._compute(indicator, limit)
        )

    # ------------------------------------------------------------------ catalog
    def _next_release(self, key: str) -> dict[str, Any] | None:
        """Next planned release from the statistics bureau's yearly schedule (a plan: dates can move)."""
        today = self.service.now().date().isoformat()
        for part, ids in SCHEDULE_INDICATORS.items():
            if key in ids:
                found = self.store.next_release(part, today, (1, 4, 7, 10) if key == "gdp" else None)
                if found is None:
                    return None
                return {"date": found[0], "time": found[1], "basis": "统计局年度发布日程表，为计划日期，可能调整"}
        return None

    def _catalog(self) -> dict[str, Any]:
        states = self.store.run_states()
        items: list[dict[str, Any]] = []
        for key, (name, frequency) in LEGACY_INDICATORS.items():
            items.append(
                {"indicator": key, "name": name, "frequency": frequency, "latest_period": None,
                 "last_collected_at": None, "data_status": "按需读取", "next_expected_release": self._next_release(key)}
            )
        for key, spec in SPECS.items():
            state = states.get(key)
            latest = self.store.latest_period(key)
            if latest is None:
                status = "来源异常" if state and state.consecutive_failures >= 3 else "待首次采集"
            elif state and state.consecutive_failures >= 3:
                status = "来源异常"
            else:
                status = "正常"
            items.append(
                {"indicator": key, "name": spec.name, "frequency": spec.frequency, "latest_period": latest,
                 "last_collected_at": state.last_success_at if state else None, "data_status": status,
                 "next_expected_release": self._next_release(key)}
            )
        return envelope(
            "ok",
            data={"count": len(items), "indicators": items},
            as_of=now_iso(self.service.now()),
            basis_items=[
                basis("indicators", "目录列出可读取的全部宏观指标；latest_period 为已入库的最新统计期；"
                      "“按需读取”的指标不经本地库，latest_period 为空；next_expected_release 来自统计局年度发布日程（计划，可能调整），央行与外管局没有官方日程表，为空"),
            ],
        )

    # ------------------------------------------------------------------ stored indicators
    def _from_store(self, spec: Spec, args: dict[str, Any]) -> dict[str, Any]:
        limit = _int_arg(args, "limit", 1, spec.max_limit, spec.default_limit)
        series = args.get("series")
        if series is not None and (not isinstance(series, str) or not series.strip() or len(series) > 40):
            raise MarketError("series 必须是不超过 40 字的非空字符串")
        as_of_visible = _visible_arg(args)
        rows = self.store.read(
            spec.id, limit_periods=limit + (1 if spec.cumulative else 0), series=series.strip() if series else None,
            as_of_visible=as_of_visible,
        )
        if not rows:
            if as_of_visible is not None:
                raise MarketError("该日期之前没有已采集的版本，无法还原当时可见的数据")
            if series:
                raise MarketError("没有找到匹配的子序列，请先不带 series 查看可用字段")
            raise MarketError("该指标正在首次准备，请约 1 分钟后再试")
        periods = sorted({row.period for row in rows}, reverse=True)
        records = self._events(rows) if spec.layout == "events" else self._wide(rows, periods)
        derived_units: dict[str, str] = {}
        if spec.cumulative and spec.layout == "wide":
            derived_units = self._derive(spec, records, rows)
            records = records[:limit]
            periods = periods[:limit]
        if spec.custom and as_of_visible is None:
            releases = self.store.releases(spec.id, periods)
            for record in records:
                if record["period"] in releases:
                    record["release"] = releases[record["period"]]
        units = {row.series_key: row.unit for row in rows if spec.layout == "wide"}
        units.update(derived_units)
        gaps = []
        if spec.layout == "wide":
            recent = set(periods[:3])
            seen: set[tuple[str, str]] = set()
            for row in rows:
                if row.value is None and row.period in recent and (row.series_key, row.period) not in seen:
                    seen.add((row.series_key, row.period))
                    gaps.append(missing(row.series_key, "该期该字段未披露", item=row.period))
        notes = [basis("records", spec.note + "；统计期、抓取时间分列，发布日期未知时为空")]
        if any(row.backfill for row in rows):
            notes.append(basis("observed_at", "较早的历史数据为首次导入，其抓取时间不代表当时可见的时间"))
        if derived_units:
            suffix = "_derived_month" if spec.frequency == "月" else "_derived_quarter"
            notes.append(basis(f"*{suffix}", "官方只发布年内累计；单期值由本期累计减上期累计推算（每年首期即累计本身，"
                               "上期缺失则为空），不是官方数字。若上期累计后来被修订，推算值会失真；披露精度较粗的累计值相减后误差会放大；同比请直接用官方 *_yoy"))
        state = self.store.run_state(spec.id)
        stale = bool(as_of_visible is None and state and state.consecutive_failures >= 3)
        data: dict[str, Any] = {"indicator": spec.id, "name": spec.name, "frequency": spec.frequency,
                                "count": len(records), "records": records}
        if units:
            data["units"] = units
        return envelope(
            "partial" if gaps else "ok",
            data=data,
            as_of=period_as_of(periods[0]),
            stale=stale,
            basis_items=notes,
            missing_items=gaps[:20],
        )

    @staticmethod
    def _wide(rows: list[StoredRow], periods: list[str]) -> list[dict[str, Any]]:
        by_period: dict[str, list[StoredRow]] = {period: [] for period in periods}
        for row in rows:
            by_period[row.period].append(row)
        records: list[dict[str, Any]] = []
        for period in periods:
            group = by_period[period]
            published = next((row.published_at for row in group if row.published_at), None)
            revised = any(row.revision_status == "修订" for row in group)
            record: dict[str, Any] = {
                "period": period,
                "published_at": published,
                "observed_at": max(row.observed_at for row in group),
                "revision_status": "修订" if revised else group[0].revision_status,
                "data_status": "partial" if any(row.value is None for row in group) else "ok",
            }
            for row in group:
                record[row.series_key] = row.value
            records.append(record)
        return records

    @staticmethod
    def _derive(spec: Spec, records: list[dict[str, Any]], rows: list[StoredRow]) -> dict[str, str]:
        """Add `<series>_derived_month|quarter` = this period's year-to-date minus the previous period's."""
        step = 1 if spec.frequency == "月" else 3
        suffix = "_derived_month" if step == 1 else "_derived_quarter"
        units = {row.series_key: row.unit for row in rows}
        level: dict[tuple[str, str], float | None] = {(row.series_key, row.period): row.value for row in rows}
        added: dict[str, str] = {}
        for record in records:
            period = record["period"]
            year, month = int(period[:4]), int(period[5:7])
            previous = f"{year}-{month - step:02d}" if month - step >= 1 else None
            for (key, at), value in list(level.items()):
                if at != period or value is None or not spec.cumulative(key):
                    continue
                if month == step:
                    derived: float | None = value
                elif previous is not None and level.get((key, previous)) is not None:
                    derived = round(value - level[(key, previous)], 6)
                else:
                    derived = None
                record[f"{key}{suffix}"] = derived
                added[f"{key}{suffix}"] = units[key]
        return added

    @staticmethod
    def _events(rows: list[StoredRow]) -> list[dict[str, Any]]:
        return [
            {"period": row.period, "code": row.series_key, "name": row.label, "amount_100m_yuan": row.value,
             "observed_at": row.observed_at, "revision_status": row.revision_status}
            for row in sorted(rows, key=lambda r: (r.period, r.series_key), reverse=True)
        ]

    def _compute(self, indicator: str, limit: int) -> dict[str, Any]:
        report, fields, note = INDICATORS[indicator]
        try:
            rows = self.sources.datacenter(
                report,
                {"sortColumns": "REPORT_DATE", "sortTypes": "-1", "pageNumber": "1", "pageSize": str(limit)},
            )
        except Exception:
            raise MarketError("宏观数据暂时取不到，稍后再试") from None
        records: list[dict[str, Any]] = []
        for raw in rows[:limit]:
            record: dict[str, Any] = {
                "month": str(raw.get("REPORT_DATE") or "")[:7] or None,
                "period": raw.get("TIME"),
            }
            for name, column in fields:
                record[name] = _number(raw.get(column))
            records.append(record)
        if not records:
            raise MarketError("没有取到该宏观指标")
        gaps = [
            missing(name, "该期该字段未披露", item=str(r["month"]))
            for r in records[:3]
            for name, _ in fields
            if r.get(name) is None
        ]
        latest = records[0]["month"]
        return envelope(
            "partial" if gaps else "ok",
            data={"indicator": indicator, "count": len(records), "records": records},
            as_of=f"{latest}-01T00:00:00+08:00" if latest else now_iso(self.service.now()),
            basis_items=[basis("records", note + "；按统计月份倒序，披露有滞后")],
            missing_items=gaps,
        )


def _visible_arg(args: dict[str, Any]) -> datetime | None:
    value = args.get("as_of_visible")
    if value is None:
        return None
    try:
        day = date.fromisoformat(str(value))
    except ValueError:
        raise MarketError("as_of_visible 必须是 YYYY-MM-DD 日期") from None
    return datetime.combine(day, dtime(23, 59, 59), tzinfo=config.CN_TZ)
