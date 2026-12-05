from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from chives_data import macro_stats as stats
from chives_data.macro_collect import MacroCollector
from chives_data.macro_store import MacroStore

FIX = Path(__file__).parent / "fixtures" / "macro" / "stats"
CST = timezone(timedelta(hours=8))
RE_FILES = ["re_2026-10", "re_2026-09", "re_2026-08", "re_2026-03", "re_2026-02"]
INC_FILES = ["inc_2026-09", "inc_2026-06", "inc_2026-03"]


def text(name: str) -> str:
    return (FIX / f"{name}.txt").read_text(encoding="utf-8")


def real_estate(name: str) -> dict[str, float]:
    return {o.series_key: o.value for o in stats.parse_real_estate(text(name)).observations}


def income(name: str) -> dict[str, float]:
    return {o.series_key: o.value for o in stats.parse_household_income(text(name)).observations}


def test_real_estate_samples_parse_and_match_the_published_text() -> None:
    for name in RE_FILES:
        parsed = stats.parse_real_estate(text(name))
        assert len(parsed.observations) in (68, 70)
    v = real_estate("re_2026-10")
    assert v["invest"] == 57215 and v["invest_yoy"] == -21.6 and v["invest_res"] == 44102
    assert v["sales_area"] == 61358 and v["sales_value"] == 58550 and v["sales_value_yoy"] == -14.3
    assert v["unsold_area"] == 74412 and v["funds_mortgage"] == 8414 and v["funds_foreign_yoy"] == -76.7
    assert v["resale_signed_area"] == 67971 and v["invest_office_yoy"] == -21.8
    early = real_estate("re_2026-02")
    assert "resale_signed_area" not in early and early["invest"] == 9612 and early["sales_value"] == 8186
    assert stats.parse_real_estate(text("re_2026-02")).period == "2026-02"
    assert stats.parse_real_estate(text("re_2026-10")).published_at == "2026-11-16T10:00:00+08:00"


def test_household_income_samples_parse_and_match_the_published_text() -> None:
    for name in INC_FILES:
        assert len(stats.parse_household_income(text(name)).observations) == 48
    v = income("inc_2026-09")
    assert v["income"] == 34230 and v["income_yoy"] == 5.3 and v["income_yoy_real"] == 4.4
    assert v["income_urban"] == 44945 and v["income_rural_yoy_real"] == 5.6
    assert v["income_wage_yoy"] == 5.3 and "income_wage_yoy_real" not in v
    assert v["income_median"] == 28388 and v["consumption"] == 22354 and v["consumption_other_yoy"] == 8.7
    assert stats.parse_household_income(text("inc_2026-09")).period == "2026-09"
    assert stats.parse_household_income(text("inc_2026-06")).period == "2026-06"
    assert stats.parse_household_income(text("inc_2026-03")).period == "2026-03"


def test_header_cells_with_ideographic_spaces_are_ignored() -> None:
    spaced = text("re_2026-10").replace("\n指标\n", "\n指\u3000标\n", 1)
    assert spaced != text("re_2026-10")
    assert stats.parse_real_estate(spaced).observations == stats.parse_real_estate(text("re_2026-10")).observations


def test_alternative_header_wording_is_ignored() -> None:
    body = text("inc_2026-09").replace("同比增长（%）", "比上年增长（%）", 1)
    assert body != text("inc_2026-09")
    assert stats.parse_household_income(body).observations == stats.parse_household_income(text("inc_2026-09")).observations


def test_tampered_tables_are_rejected_not_partially_returned() -> None:
    broken = text("re_2026-10").replace("房屋竣工面积（万平方米）\n25544\n-26.6\n", "")
    with pytest.raises(stats.StatsParseError) as error:
        stats.parse_real_estate(broken)
    assert error.value.code.startswith(("missing:", "duplicate_row:"))
    with pytest.raises(stats.StatsParseError):
        stats.parse_real_estate(text("re_2026-10").replace("57215\n-21.6", "57215\n暂无"))
    with pytest.raises(stats.StatsParseError):
        stats.parse_real_estate(text("re_2026-10").replace("表1", "表甲", 1))
    with pytest.raises(stats.StatsParseError):
        stats.parse_household_income(text("inc_2026-09").replace("全国居民人均消费支出\n22354\n3.6（2.7）\n", ""))
    with pytest.raises(stats.StatsParseError):
        stats.parse_household_income(text("inc_2026-09").replace("医疗保健\n1974\n2.3\n", "", 1))
    with pytest.raises(stats.StatsParseError):
        stats.parse_household_income("无关标题\n2026-10-19 10:00\n正文")


def test_discovery_and_extraction() -> None:
    first = stats.list_articles((FIX / "list_0.html").read_text(encoding="utf-8"), stats.real_estate_period)
    assert [a.period for a in first] == ["2026-10"]
    assert first[0].path == "/sj/zxfb/202611/t20261116_1965840.html"
    second = stats.list_articles((FIX / "list_1.html").read_text(encoding="utf-8"), stats.income_period)
    assert [a.period for a in second] == ["2026-09"]
    assert stats.income_period("2025年全国居民收入和消费支出情况") == "2025-12"
    assert stats.real_estate_period("2026年1-3月份全国房地产市场基本情况") == "2026-03"
    assert stats.real_estate_period("无关") is None
    page = (FIX / "page_re_2026-10.html").read_text(encoding="utf-8")
    extracted = stats.extract_article(page)
    assert extracted.startswith("2026年1—10月份全国房地产市场基本情况\n2026-11-16 10:00\n")
    assert stats.parse_real_estate(extracted).observations == stats.parse_real_estate(text("re_2026-10")).observations
    inc_page = stats.extract_article((FIX / "page_inc_2026-09.html").read_text(encoding="utf-8"))
    assert stats.parse_household_income(inc_page).observations == stats.parse_household_income(text("inc_2026-09")).observations
    with pytest.raises(stats.StatsParseError):
        stats.extract_article("<html></html>")


def fake_site():
    """List pages 0/1 and article pages built from the fixtures; every call is recorded."""
    calls: list[str] = []
    list0 = (FIX / "list_0.html").read_text(encoding="utf-8")
    list1 = (FIX / "list_1.html").read_text(encoding="utf-8")
    re_page = (FIX / "page_re_2026-10.html").read_text(encoding="utf-8")
    inc_page = (FIX / "page_inc_2026-09.html").read_text(encoding="utf-8")
    pages = {
        "/sj/zxfb/": list0,
        "/sj/zxfb/index_1.html": list1,
        "/sj/zxfb/202611/t20261116_1965840.html": re_page,
        "/sj/zxfb/202610/t20261019_1965615.html": re_page.replace("2026年1—10月份", "2026年1—9月份"),
        "/sj/zxfb/202610/t20261019_1965612.html": inc_page,
    }

    def get(host: str, path: str) -> str:
        assert host == stats.HOST
        calls.append(path)
        if path not in pages:
            raise RuntimeError("404")
        return pages[path]

    get.calls = calls  # type: ignore[attr-defined]
    return get


def test_collect_real_estate_backfill_then_incremental(tmp_path) -> None:
    store = MacroStore(tmp_path / "s.sqlite")
    get = fake_site()
    now = datetime(2026, 12, 4, 9, tzinfo=CST)
    counts = stats.collect("real_estate", store, get, now=now)
    assert counts["inserted"] == 140 and store.periods("real_estate") == {"2026-09", "2026-10"}
    release = store.releases("real_estate", ["2026-10"])["2026-10"]
    assert release["publisher"] == "国家统计局" and release["url"].startswith("https://www.stats.gov.cn/sj/zxfb/2026")
    assert all(r.backfill and r.published_at_basis == "official" for r in store.read("real_estate", limit_periods=2))
    get.calls.clear()
    again = stats.collect("real_estate", store, get, now=now + timedelta(hours=12))
    assert again == {"inserted": 0, "revised": 0, "unchanged": 0}
    assert get.calls == ["/sj/zxfb/", "/sj/zxfb/index_1.html"]


def test_collect_income_and_failure_recorded_by_collector(tmp_path) -> None:
    store = MacroStore(tmp_path / "s.sqlite")
    clock = lambda: datetime(2026, 12, 4, 9, tzinfo=CST)  # noqa: E731
    collector = MacroCollector(store, lambda spec, kwargs: [], now=clock, http=fake_site())
    assert collector.collect("household_income")["ok"] is True
    assert store.periods("household_income") == {"2026-09"}
    empty = MacroStore(tmp_path / "e.sqlite")
    result = MacroCollector(empty, lambda s, k: [], now=clock, http=lambda h, p: "<html></html>").collect("real_estate")
    assert result["ok"] is False and result["error"] == "empty_list" and empty.periods("real_estate") == set()
    assert empty.run_state("real_estate").consecutive_failures == 1
    site = fake_site()
    tampered = MacroCollector(
        MacroStore(tmp_path / "t.sqlite"), lambda s, k: [], now=clock,
        http=lambda h, p: site(h, p).replace("房地产开发投资", "开发投资额"),
    ).collect("real_estate")
    assert tampered["ok"] is False and tampered["error"].startswith(("unexpected_row", "missing"))


def test_tool_exposes_new_indicators(tmp_path) -> None:
    from chives_data.service import GatewayService

    store = MacroStore(tmp_path / "t.sqlite")
    now = datetime(2026, 12, 4, 9, tzinfo=CST)
    stats.collect("real_estate", store, fake_site(), now=now)
    stats.collect("household_income", store, fake_site(), now=now)
    service = GatewayService(macro_store=store)
    result = service.call("market_macro", {"indicator": "real_estate", "limit": 1, "series": "sales_value"})
    record = result["data"]["records"][0]
    assert result["status"] == "ok" and record["sales_value"] == 58550 and record["release"]["publisher"] == "国家统计局"
    assert result["data"]["units"]["sales_value_yoy"] == "%"
    result = service.call("market_macro", {"indicator": "household_income", "series": "income_yoy_real"})
    assert result["data"]["records"][0]["income_yoy_real"] == 4.4
