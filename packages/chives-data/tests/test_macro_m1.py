"""Macro observation store, indicator parsers, collector schedule and the extended market_macro tool."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta

import pytest

from chives_data import config
from chives_data.macro_collect import MacroCollector, is_due
from chives_data.macro_indicators import SPECS, parse_house_price, parse_tax_receipts, parse_unemployment, period_as_of
from chives_data.macro_store import MacroStore, Obs, RunState
from fakes import CN, make_service

T0 = datetime(2026, 12, 3, 17, 40, tzinfo=CN)


def _store(tmp_path) -> MacroStore:
    return MacroStore(tmp_path / "m.sqlite")


# ---------------------------------------------------------------- store
def test_store_first_import_is_backfill_then_new_rows_are_initial_and_changes_are_revisions(tmp_path):
    store = _store(tmp_path)
    counts = store.put_observations("lpr", "月", [Obs("2026-10-20", "lpr_1y_pct", 3.0, "pct")], observed_at=T0)
    assert counts["inserted"] == 1
    again = store.put_observations("lpr", "月", [Obs("2026-10-20", "lpr_1y_pct", 3.0, "pct")], observed_at=T0 + timedelta(hours=1))
    assert again == {"inserted": 0, "revised": 0, "unchanged": 1}
    store.put_observations("lpr", "月", [Obs("2026-11-20", "lpr_1y_pct", 3.0, "pct")], observed_at=T0 + timedelta(days=1))
    store.put_observations("lpr", "月", [Obs("2026-10-20", "lpr_1y_pct", 2.9, "pct")], observed_at=T0 + timedelta(days=2))
    rows = {(r.period, r.revision_status, r.backfill) for r in store.read("lpr", limit_periods=5)}
    assert ("2026-10-20", "修订", False) in rows
    assert ("2026-11-20", "初值", False) in rows
    newest = [r for r in store.read("lpr", limit_periods=5) if r.period == "2026-10-20"]
    assert len(newest) == 1 and newest[0].value == 2.9


def test_store_as_of_visible_rebuilds_the_past_and_skips_backfill(tmp_path):
    store = _store(tmp_path)
    store.put_observations("lpr", "月", [Obs("2026-09-20", "lpr_1y_pct", 3.0, "pct")], observed_at=T0)
    store.put_observations("lpr", "月", [Obs("2026-10-20", "lpr_1y_pct", 3.0, "pct")], observed_at=T0 + timedelta(days=10))
    store.put_observations("lpr", "月", [Obs("2026-10-20", "lpr_1y_pct", 2.9, "pct")], observed_at=T0 + timedelta(days=20))
    assert store.read("lpr", limit_periods=5, as_of_visible=T0 + timedelta(days=5)) == []
    visible = store.read("lpr", limit_periods=5, as_of_visible=T0 + timedelta(days=15))
    assert [(r.period, r.value) for r in visible] == [("2026-10-20", 3.0)]


def test_store_keeps_null_as_missing_never_zero(tmp_path):
    store = _store(tmp_path)
    store.put_observations("x", "月", [Obs("2026-10", "a", None, "pct")], observed_at=T0)
    (row,) = store.read("x", limit_periods=1)
    assert row.value is None and row.data_status == "missing"


# ---------------------------------------------------------------- parsers
def test_period_helpers():
    assert period_as_of("2026-12-03") == "2026-12-03T00:00:00+08:00"
    assert period_as_of("2026-10") == "2026-10-01T00:00:00+08:00"
    assert period_as_of("2026Q3") == "2026-09-01T00:00:00+08:00"


def test_parse_unemployment_maps_items_and_skips_unknown():
    out = parse_unemployment([
        {"date": "202610", "item": "全国城镇调查失业率 ", "value": "5.1"},
        {"date": "202610", "item": "全国城镇本地户籍劳动力失业率", "value": "5.2"},
        {"date": "202610", "item": "别的口径", "value": "9"},
    ])
    assert {(o.period, o.series_key, o.value) for o in out} == {
        ("2026-10", "surveyed_national_pct", 5.1), ("2026-10", "surveyed_local_hukou_pct", 5.2)}


def test_parse_tax_receipts_uses_cumulative_quarter_periods():
    out = parse_tax_receipts([{"季度": "2026年第1-3季度", "税收收入合计": 140706.0, "较上年同期": 6.1, "季度环比": -0.13}])
    assert {o.period for o in out} == {"2026Q3"}
    assert next(o for o in out if o.series_key == "ytd_100m_yuan").value == 140706.0


def test_parse_house_price_keys_by_city():
    out = parse_house_price([{"日期": date(2026, 10, 1), "城市": "北京", "新建商品住宅价格指数-同比": 97.4,
                              "新建商品住宅价格指数-环比": 99.9, "二手住宅价格指数-同比": 98.5, "二手住宅价格指数-环比": 100.0}])
    assert {o.series_key for o in out} == {"北京.new_yoy_index", "北京.new_mom_index", "北京.used_yoy_index", "北京.used_mom_index"}
    assert all(o.period == "2026-10" for o in out)


def test_yield_curve_keeps_only_government_curve_and_nan_becomes_none():
    spec = SPECS["yield_curve"]
    out = spec.parse([
        {"曲线名称": "中债国债收益率曲线", "日期": date(2026, 12, 2), "3月": 1.1804, "6月": 1.1929, "1年": 1.1666,
         "3年": 1.1845, "5年": 1.3062, "7年": 1.3759, "10年": 1.5509, "30年": float("nan")},
        {"曲线名称": "中债商业银行普通债收益率曲线(AAA)", "日期": date(2026, 12, 2), "3月": 9.0},
    ])
    values = {o.series_key: o.value for o in out}
    assert values["cgb_10y_pct"] == 1.5509 and values["cgb_30y_pct"] is None
    assert len(out) == 8


def test_fx_parser_separates_direct_and_inverse_quotes():
    out = SPECS["fx_central_parity"].parse([{"日期": "2026-12-03", "美元": 670.52, "韩元": 19853.0}])
    keys = {o.series_key: o.value for o in out}
    assert keys["cny_per_100_usd"] == 670.52 and keys["foreign_per_100_cny_krw"] == 19853.0


# ---------------------------------------------------------------- collector
def _collector(tmp_path, records, *, now=T0):
    store = _store(tmp_path)
    calls = []

    def fetcher(spec, kwargs):
        calls.append((spec.id, kwargs))
        if isinstance(records, Exception):
            raise records
        return records

    return MacroCollector(store, fetcher, now=lambda: now), store, calls


def test_collect_success_failure_and_parse_error_are_recorded(tmp_path):
    collector, store, calls = _collector(tmp_path, [{"date": "2026-12-03", "FR007": 1.32}])
    assert collector.collect("repo_rate")["ok"] is True
    assert store.run_state("repo_rate").last_status == "ok"
    assert calls[0][1]["start_date"] == (T0.date() - timedelta(days=90)).strftime("%Y%m%d")  # first run backfills
    collector.collect("repo_rate")
    assert calls[1][1]["start_date"] == (T0.date() - timedelta(days=20)).strftime("%Y%m%d")

    broken, store2, _ = _collector(tmp_path / "b", RuntimeError("boom"))
    assert broken.collect("lpr") == {"indicator": "lpr", "ok": False, "error": "RuntimeError"}
    state = store2.run_state("lpr")
    assert state.last_status == "source_error" and state.consecutive_failures == 1 and not store2.has_rows("lpr")

    empty, store3, _ = _collector(tmp_path / "c", [{"unrelated": 1}])
    assert empty.collect("lpr")["error"] == "parse_error"


def _state(**kw):
    base = dict(indicator_id="x", last_attempt_at=None, last_success_at=None, last_status=None, last_error=None,
                last_rows=0, consecutive_failures=0)
    base.update(kw)
    return RunState(**base)


def test_schedule_daily_slots_weekends_retry_and_poll():
    daily, monthly = SPECS["repo_rate"], SPECS["lpr"]
    thu = datetime(2026, 12, 3, 17, 40, tzinfo=CN)  # Thursday
    assert is_due(daily, None, thu)
    morning_done = _state(last_success_at=datetime(2026, 12, 3, 9, 0, tzinfo=CN).isoformat(), last_status="ok")
    assert is_due(daily, morning_done, thu)  # 17:30 slot passed since last success
    evening_done = _state(last_success_at=datetime(2026, 12, 3, 17, 35, tzinfo=CN).isoformat(), last_status="ok")
    assert not is_due(daily, evening_done, thu)
    assert is_due(daily, evening_done, datetime(2026, 12, 3, 20, 5, tzinfo=CN))  # 20:00 slot
    saturday = datetime(2026, 12, 5, 18, 0, tzinfo=CN)
    assert not is_due(daily, _state(last_success_at=datetime(2026, 12, 4, 20, 5, tzinfo=CN).isoformat(), last_status="ok"), saturday)
    failed = _state(last_attempt_at=(thu - timedelta(minutes=5)).isoformat(), last_status="source_error")
    assert not is_due(daily, failed, thu)  # retry back-off
    assert is_due(daily, _state(last_attempt_at=(thu - timedelta(hours=1)).isoformat(), last_status="source_error"), thu)
    assert not is_due(monthly, _state(last_success_at=(thu - timedelta(hours=1)).isoformat(), last_status="ok"), thu)
    assert is_due(monthly, _state(last_success_at=(thu - timedelta(hours=13)).isoformat(), last_status="ok"), thu)


def test_daily_times_are_configurable_constants():
    assert config.MACRO_DAILY_TIMES == ("17:30", "20:00")


# ---------------------------------------------------------------- tool
def _filled_service(tmp_path):
    service = make_service()
    store = service.macro_store
    store.put_observations("yield_curve", "日", [
        Obs("2026-12-01", "cgb_10y_pct", 1.54, "pct"), Obs("2026-12-02", "cgb_10y_pct", 1.5509, "pct"),
        Obs("2026-12-02", "cgb_30y_pct", None, "pct")], observed_at=T0)
    store.put_observations("treasury_issuance", "事件", [
        Obs("2026-12-02", "019855", 260.0, "100m_yuan", "26国债21"),
        Obs("2026-11-20", "260021", 250.0, "100m_yuan", "26附息国债21")], observed_at=T0)
    return service


def _no_leak(payload):
    text = json.dumps(payload, ensure_ascii=False).lower()
    for word in config.FORBIDDEN_OUTPUT:
        assert word.lower() not in text, word


def test_tool_catalog_lists_all_indicators_with_state(tmp_path):
    service = _filled_service(tmp_path)
    payload = service.call("market_macro", {})
    rows = {r["indicator"]: r for r in payload["data"]["indicators"]}
    assert payload["status"] == "ok" and len(rows) == 10 + len(SPECS)
    assert rows["yield_curve"]["latest_period"] == "2026-12-02" and rows["yield_curve"]["data_status"] == "正常"
    assert rows["lpr"]["data_status"] == "待首次采集" and rows["cpi"]["data_status"] == "按需读取"
    _no_leak(payload)


def test_tool_wide_series_units_missing_and_filter(tmp_path):
    service = _filled_service(tmp_path)
    payload = service.call("market_macro", {"indicator": "yield_curve", "limit": 5})
    assert payload["status"] == "partial"
    latest = payload["data"]["records"][0]
    assert latest["period"] == "2026-12-02" and latest["cgb_10y_pct"] == 1.5509 and latest["cgb_30y_pct"] is None
    assert latest["published_at"] is None and latest["observed_at"].startswith("2026-12-03")
    assert payload["data"]["units"]["cgb_10y_pct"] == "pct"
    assert payload["as_of"] == "2026-12-02T00:00:00+08:00"
    assert {m["field"] for m in payload["missing"]} == {"cgb_30y_pct"}
    filtered = service.call("market_macro", {"indicator": "yield_curve", "series": "10y"})
    assert filtered["status"] == "ok" and "cgb_30y_pct" not in filtered["data"]["records"][0]
    _no_leak(payload)


def test_tool_events_layout_and_errors(tmp_path):
    service = _filled_service(tmp_path)
    payload = service.call("market_macro", {"indicator": "treasury_issuance"})
    assert [r["code"] for r in payload["data"]["records"]] == ["019855", "260021"]
    assert payload["data"]["records"][0]["amount_100m_yuan"] == 260.0
    assert service.call("market_macro", {"indicator": "lpr"})["status"] == "unavailable"  # not collected yet
    assert service.call("market_macro", {"indicator": "yield_curve", "series": "zzz"})["status"] == "unavailable"
    assert service.call("market_macro", {"indicator": "yield_curve", "as_of_visible": "nope"})["status"] == "unavailable"
    assert service.call("market_macro", {"indicator": "yield_curve", "limit": 0})["status"] == "unavailable"


def test_tool_as_of_visible_excludes_first_import_rows(tmp_path):
    service = _filled_service(tmp_path)
    payload = service.call("market_macro", {"indicator": "yield_curve", "as_of_visible": "2026-12-10"})
    assert payload["status"] == "unavailable"  # the only rows came from the first history load
    legacy = service.call("market_macro", {"indicator": "cpi", "as_of_visible": "2026-12-10"})
    assert legacy["status"] == "unavailable" and "历史可见版本" in legacy["message"]
