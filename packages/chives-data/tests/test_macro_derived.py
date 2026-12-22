from __future__ import annotations

from datetime import datetime, timedelta, timezone

from chives_data.macro_store import MacroStore, Obs
from chives_data.service import GatewayService

CST = timezone(timedelta(hours=8))
NOW = datetime(2026, 12, 4, 9, tzinfo=CST)


def seeded(tmp_path, indicator: str, frequency: str, rows: list[tuple[str, str, float, str]]) -> GatewayService:
    store = MacroStore(tmp_path / "d.sqlite")
    store.put_observations(indicator, frequency, [Obs(p, k, v, u) for p, k, v, u in rows], observed_at=NOW)
    return GatewayService(macro_store=store)


def test_social_financing_derives_single_month_from_cumulative(tmp_path) -> None:
    rows = [("2026-01", "sf_flow_ytd", 72200, "亿元"), ("2026-02", "sf_flow_ytd", 96000, "亿元"),
            ("2026-03", "sf_flow_ytd", 148300, "亿元"), ("2026-03", "sf_flow_ytd_yoy", 1.0, "%"),
            ("2026-03", "sf_stock", 4500000, "亿元")]
    service = seeded(tmp_path, "social_financing", "月", rows)
    result = service.call("market_macro", {"indicator": "social_financing", "limit": 3})
    by = {r["period"]: r for r in result["data"]["records"]}
    assert by["2026-01"]["sf_flow_ytd_derived_month"] == 72200  # January is the cumulative itself
    assert by["2026-02"]["sf_flow_ytd_derived_month"] == 23800
    assert by["2026-03"]["sf_flow_ytd_derived_month"] == 52300
    assert "sf_stock_derived_month" not in by["2026-03"] and "sf_flow_ytd_yoy_derived_month" not in by["2026-03"]
    assert result["data"]["units"]["sf_flow_ytd_derived_month"] == "亿元"
    assert any("推算" in item["note"] for item in result["basis"])


def test_limit_trims_but_the_oldest_row_still_gets_its_derived_value(tmp_path) -> None:
    rows = [("2026-01", "sf_flow_ytd", 100, "亿元"), ("2026-02", "sf_flow_ytd", 250, "亿元"), ("2026-03", "sf_flow_ytd", 450, "亿元")]
    service = seeded(tmp_path, "social_financing", "月", rows)
    result = service.call("market_macro", {"indicator": "social_financing", "limit": 2})
    records = result["data"]["records"]
    assert [r["period"] for r in records] == ["2026-03", "2026-02"]
    assert records[1]["sf_flow_ytd_derived_month"] == 150 and records[0]["sf_flow_ytd_derived_month"] == 200


def test_real_estate_has_no_january_so_february_is_not_derived_and_stocks_are_skipped(tmp_path) -> None:
    rows = [("2026-02", "invest", 9612, "亿元"), ("2026-03", "invest", 17720, "亿元"),
            ("2026-02", "unsold_area", 79998, "万平方米"), ("2026-03", "unsold_area", 80000, "万平方米"),
            ("2026-03", "construction_area", 1, "万平方米")]
    service = seeded(tmp_path, "real_estate", "月", rows)
    by = {r["period"]: r for r in service.call("market_macro", {"indicator": "real_estate"})["data"]["records"]}
    assert by["2026-02"]["invest_derived_month"] is None
    assert by["2026-03"]["invest_derived_month"] == 8108
    assert "unsold_area_derived_month" not in by["2026-03"] and "construction_area_derived_month" not in by["2026-03"]


def test_household_income_derives_quarters_and_skips_medians(tmp_path) -> None:
    rows = [("2026-03", "income", 12782, "元"), ("2026-06", "income", 22981, "元"), ("2026-09", "income", 34230, "元"),
            ("2026-09", "income_median", 28388, "元"), ("2026-09", "income_yoy", 5.3, "%")]
    service = seeded(tmp_path, "household_income", "季", rows)
    result = service.call("market_macro", {"indicator": "household_income", "limit": 3})
    by = {r["period"]: r for r in result["data"]["records"]}
    assert by["2026-03"]["income_derived_quarter"] == 12782
    assert by["2026-06"]["income_derived_quarter"] == 10199 and by["2026-09"]["income_derived_quarter"] == 11249
    assert "income_median_derived_quarter" not in by["2026-09"] and "income_yoy_derived_quarter" not in by["2026-09"]


def test_legacy_notes_state_the_known_caveats() -> None:
    from chives_data.macro_service import INDICATORS

    assert "社会融资规模口径" in INDICATORS["new_loans"][2] and "金融机构口径" in INDICATORS["new_loans"][2]
    assert "未做季节调整" in INDICATORS["retail_sales"][2]
    assert "推算" in INDICATORS["fixed_investment"][2]
