from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from chives_data import macro_policy as policy
from chives_data.macro_collect import JOBS, MacroCollector
from chives_data.macro_store import MacroStore
from chives_data.service import GatewayService

FIX = Path(__file__).parent / "fixtures" / "macro" / "policy"
CST = timezone(timedelta(hours=8))
NOW = datetime(2026, 12, 4, 10, tzinfo=CST)


def page(name: str) -> str:
    return (FIX / name).read_text(encoding="utf-8")


def entries(item_part: str) -> list[policy.CalendarEntry]:
    return [e for e in policy.parse_calendar(page("calendar.html")) if item_part in e.item]


def test_calendar_dates_times_and_footnote_digits() -> None:
    cpi = {e.release_date: e.release_time for e in entries("居民消费价格指数")}
    assert cpi["2026-12-09"] == "9:30" and cpi["2026-01-09"] == "9:30" and len(cpi) == 12
    gdp = {e.release_date: e.release_time for e in entries("国民经济运行情况")}
    assert gdp["2026-12-15"] == "10:00" and gdp["2026-08-17"] == "15:00" and "2026-02-15" not in gdp
    pmi = [e.release_date for e in entries("采购经理指数")]
    assert "2026-03-04" in pmi and "2026-03-31" in pmi  # "4/三注531/二": the footnote digit is not part of the day
    assert policy.parse_calendar(page("calendar.html"))[0].release_date.startswith("2026")


def test_calendar_rejects_a_changed_layout_or_a_wrong_weekday() -> None:
    with pytest.raises(policy.FeedParseError):
        policy.parse_calendar("<html>nothing</html>")
    broken = page("calendar.html").replace("9/三", "9/四", 1)
    assert broken != page("calendar.html")
    with pytest.raises(policy.FeedParseError) as error:
        policy.parse_calendar(broken)
    assert error.value.code in {"weekday_mismatch", "calendar_items_missing"}


def test_policy_list_parsers() -> None:
    om = policy.parse_pboc_list(page("pboc_om.html"))
    assert om[0].published_at == "2026-12-04" and "公开市场业务交易公告" in om[0].title
    assert all(i.url.startswith("https://www.pbc.gov.cn/") for i in om)
    rate = policy.parse_pboc_list(page("pboc_rate.html"))
    assert "贷款市场报价利率" in rate[0].title and rate[0].published_at == "2026-11-20"
    news = policy.parse_pboc_list(page("pboc_news.html"))
    assert "..." not in news[1].title and "人工智能、货币政策和金融稳定" in news[1].title  # full title from the attribute
    mof = policy.parse_mof_list(page("mof.html"))
    assert mof[0].title.startswith("财政部等五部门制定印发") and mof[0].published_at == "2026-11-25" and "首页" not in mof[0].title
    csrc = policy.parse_csrc_json(page("csrc.json"))
    assert len(csrc) == 18 and csrc[0].url.startswith("https://www.csrc.gov.cn/") and csrc[0].published_at == "2026-11-27"
    for bad in (policy.parse_pboc_list, policy.parse_mof_list, policy.parse_csrc_json):
        with pytest.raises(policy.FeedParseError):
            bad("<html>no list</html>")


def fake_get(fail: set[str] | None = None):
    fail = fail or set()
    calls: list[tuple[str, str]] = []

    def get(host: str, path: str) -> str:
        calls.append((host, path))
        if host in fail:
            raise RuntimeError("down")
        if host == "www.stats.gov.cn":
            return page("calendar.html")
        if host == "www.csrc.gov.cn":
            return page("csrc.json")
        if host == "www.mof.gov.cn":
            return page("mof.html")
        return page({"125431": "pboc_om.html", "125440": "pboc_rate.html", "113469": "pboc_news.html"}[
            next(k for k in ("125431", "125440", "113469") if k in path)])

    get.calls = calls  # type: ignore[attr-defined]
    return get


def collector(tmp_path, get) -> MacroCollector:
    return MacroCollector(MacroStore(tmp_path / "p.sqlite"), lambda s, k: [], now=lambda: NOW, http=get)


def test_jobs_collect_and_dedupe(tmp_path) -> None:
    c = collector(tmp_path, fake_get())
    cal = c.collect_job("stats_calendar")
    assert cal["ok"] and cal["entries"] > 100
    first = c.collect_job("policy_events")
    assert first["ok"] and first["csrc_news"] == 18 and first["mof_policy"] == 25
    again = c.collect_job("policy_events")
    assert again["ok"] and all(v == 0 for k, v in again.items() if k not in ("indicator", "ok"))
    assert c.store.next_release("居民消费价格指数", "2026-12-04") == ("2026-12-09", "9:30")
    assert c.store.next_release("居民消费价格指数", "2026-12-10") is None
    assert c.store.next_release("国民经济运行情况", "2026-12-16", (1, 4, 7, 10)) is None


def test_one_failing_feed_is_isolated_and_all_failing_is_an_error(tmp_path) -> None:
    c = collector(tmp_path, fake_get({"www.mof.gov.cn"}))
    result = c.collect_job("policy_events")
    assert result["ok"] and result["_errors"] == 1 and "mof_policy" not in result and result["csrc_news"] == 18
    dead = collector(tmp_path / "x", fake_get({"www.pbc.gov.cn", "www.mof.gov.cn", "www.csrc.gov.cn"}))
    failed = dead.collect_job("policy_events")
    assert failed["ok"] is False and failed["error"].startswith("all_feeds_failed")
    assert dead.store.run_state("policy_events").consecutive_failures == 1


def test_jobs_are_scheduled_by_interval(tmp_path) -> None:
    c = collector(tmp_path, fake_get())
    assert set(c.due_jobs()) == set(JOBS)
    c.collect_job("policy_events")
    c.collect_job("stats_calendar")
    assert c.due_jobs() == []
    later = MacroCollector(c.store, lambda s, k: [], now=lambda: NOW + timedelta(hours=4), http=fake_get())
    assert set(later.due_jobs()) == {"policy_events"}


def service_with(tmp_path) -> GatewayService:
    c = collector(tmp_path, fake_get())
    c.collect_job("stats_calendar")
    c.collect_job("policy_events")
    return GatewayService(macro_store=c.store, now=lambda: NOW)


def test_policy_events_tool(tmp_path) -> None:
    service = service_with(tmp_path)
    result = service.call("policy_events", {"days": 30, "limit": 100})
    assert result["status"] == "ok"
    items = result["data"]["items"]
    assert items and all(i["untrusted_text"] is True and i["date"] >= result["data"]["since"] for i in items)
    assert [i["date"] for i in items] == sorted((i["date"] for i in items), reverse=True)
    only = service.call("policy_events", {"category": "rate", "publishers": ["pboc"]})["data"]["items"]
    assert only and {i["category"] for i in only} == {"rate"} and {i["publisher_id"] for i in only} == {"pboc"}
    assert service.call("policy_events", {"category": "bogus"})["status"] == "unavailable"
    assert service.call("policy_events", {"publishers": ["nope"]})["status"] == "unavailable"
    assert service.call("policy_events", {"days": 500})["status"] == "unavailable"
    empty = GatewayService(macro_store=MacroStore(tmp_path / "empty.sqlite"), now=lambda: NOW)
    assert empty.call("policy_events", {})["status"] == "unavailable"


def test_catalog_shows_next_expected_release(tmp_path) -> None:
    service = service_with(tmp_path)
    catalog = {i["indicator"]: i for i in service.call("market_macro", {})["data"]["indicators"]}
    assert catalog["cpi"]["next_expected_release"]["date"] == "2026-12-09"
    assert catalog["cpi"]["next_expected_release"]["time"] == "9:30"
    assert catalog["gdp"]["next_expected_release"] is None  # quarterly: next one is in January 2027, not on this year's plan
    assert catalog["real_estate"]["next_expected_release"]["date"] == "2026-12-15"
    assert catalog["lpr"]["next_expected_release"] is None  # no official schedule for central-bank releases
