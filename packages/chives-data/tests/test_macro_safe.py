from __future__ import annotations

import html
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from chives_data import macro_safe as safe
from chives_data.macro_collect import MacroCollector
from chives_data.macro_store import MacroStore

FIX = Path(__file__).parent / "fixtures" / "macro" / "safe"
CST = timezone(timedelta(hours=8))
BOP_FILES = ["q3", "q2p", "q2f", "q1f", "q4f"]
TRADE_FILES = ["m10", "m09", "m08", "m07"]


def text(name: str) -> str:
    return (FIX / f"{name}.txt").read_text(encoding="utf-8")


def values(name: str, parse) -> dict[str, float]:
    return {o.series_key: o.value for o in parse(text(name)).observations}


def test_all_samples_parse() -> None:
    periods = {name: safe.parse_bop(text(name)).period for name in BOP_FILES}
    assert periods == {"q3": "2026Q3", "q2p": "2026Q2", "q2f": "2026Q2", "q1f": "2026Q1", "q4f": "2025Q4"}
    for name in TRADE_FILES:
        assert len(safe.parse_trade(text(name)).observations) == 90


def test_quarterly_values_match_the_published_text() -> None:
    v = values("q3", safe.parse_bop)
    assert v["1_cny"] == 18722 and v["1_usd"] == 2761 and v["1_sdr"] == 2023
    assert v["1.A.a_cny"] == 23743 and v["1.A.b_cny"] == -4331 and v["1.B_cny"] == -1143 and v["1.C_cny"] == 453
    assert v["2_cny"] == -18722 and v["1_credit_cny"] == 97927 and v["1_debit_cny"] == -79205
    assert v["2.2.2.4_cny"] == -3212 and v["ytd_1_cny"] == 44801 and v["ytd_1.A.a_usd"] == 8764
    assert "3_cny" not in v  # net errors and omissions are published as "/"
    assert safe.parse_bop(text("q3")).published_at == "2026-11-13T17:00:17+08:00"


def test_preliminary_and_revised_tables_differ_for_the_same_quarter() -> None:
    preliminary, revised = values("q2p", safe.parse_bop), values("q2f", safe.parse_bop)
    assert preliminary["1_cny"] == 13337 and revised["1_cny"] == 13243
    assert "1.A.b.4_cny" in preliminary and "1.A.b.4_cny" not in revised
    assert revised["2.2_asset_cny"] is not None


def test_monthly_values_match_the_published_text() -> None:
    v = values("m10", safe.parse_trade)
    assert v["0_cny"] == 5784 and v["0_usd"] == 860 and v["0_credit_cny"] == 30744 and v["0_debit_usd"] == -3713
    assert v["1_cny"] == 7083 and v["2_usd"] == -193 and v["2.12_debit_cny"] == -11
    assert safe.parse_trade(text("m10")).period == "2026-10"


def test_titles() -> None:
    assert safe.bop_period("国家外汇管理局公布2025年四季度及全年我国国际收支平衡表初步数") == "2025Q4"
    assert safe.bop_period("2026年上半年中国国际收支报告") is None
    assert safe.trade_period("国家外汇管理局公布2026年7月我国国际收支货物和服务贸易数据") == "2026-07"
    assert safe.trade_period("无关") is None


def test_tampered_tables_are_rejected() -> None:
    with pytest.raises(safe.SafeParseError) as error:
        safe.parse_bop(text("q3").replace("1.A.a 货物\n7\n", "1.A.a 货物\n8\n", 1))
    assert error.value.code == "row_number_mismatch"
    with pytest.raises(safe.SafeParseError):
        safe.parse_bop(text("q3").replace("18722\n2761\n2023", "18722\n暂无\n2023", 1))
    with pytest.raises(safe.SafeParseError):
        safe.parse_bop(text("q3").replace("项 目", "项目名", 1).replace("项目名", "x"))
    with pytest.raises(safe.SafeParseError):
        safe.parse_trade(text("m10").replace("2.1加工服务差额", "2.1加工服务差额\n多余", 1))
    with pytest.raises(safe.SafeParseError):
        safe.parse_trade(text("m10").replace("1.货物贸易差额", "货物贸易", 1))
    with pytest.raises(safe.SafeParseError):
        safe.parse_trade("未知标题\n2026-11-27 17:00:00\n正文")


def test_discovery_and_extraction() -> None:
    page = (FIX / "list.html").read_text(encoding="utf-8")
    bop = safe.list_releases(page, safe.bop_period)
    assert [(r.period, r.path) for r in bop] == [("2026Q3", "/safe/2026/1113/28095.html"), ("2026Q2", "/safe/2026/0929/27942.html")]
    trade = safe.list_releases(page, safe.trade_period)
    assert [r.period for r in trade] == ["2026-10", "2026-09", "2026-08"]
    both = safe.list_releases((FIX / "list_2.html").read_text(encoding="utf-8"), safe.bop_period)
    assert [r.period for r in both] == ["2026Q2", "2026Q1"]  # preliminary and revised Q2 are both listed
    extracted = safe.extract_release(wrap("q3"))
    assert extracted.split("\n")[0].startswith("国家外汇管理局公布2026年三季度")
    assert safe.parse_bop(extracted).observations == safe.parse_bop(text("q3")).observations
    with pytest.raises(safe.SafeParseError):
        safe.extract_release("<html></html>")


def wrap(name: str) -> str:
    lines = text(name).split("\n")
    title, stamp, body = lines[0], lines[1], lines[2:]
    cells = "".join(f"<p>{html.escape(line)}</p>" for line in body)
    return (f"<html><head><title>{html.escape(title)}_数据解读_国家外汇管理局门户网站</title></head><body>"
            f'<div>{stamp}</div><div class="detail_content" id="content">{cells}</div></body></html>')


class Site:
    def __init__(self, listings: dict[str, str], articles: dict[str, str]) -> None:
        self.listings, self.articles, self.calls = listings, articles, []

    def __call__(self, host: str, path: str) -> str:
        assert host == safe.HOST
        self.calls.append(path)
        if path in self.listings:
            return (FIX / self.listings[path]).read_text(encoding="utf-8")
        if path in self.articles:
            return wrap(self.articles[path])
        raise RuntimeError("404")


ARTICLES = {
    "/safe/2026/1113/28095.html": "q3", "/safe/2026/0929/27942.html": "q2f", "/safe/2026/0814/27779.html": "q2p",
    "/safe/2026/0626/27617.html": "q1f", "/safe/2026/1127/28178.html": "m10", "/safe/2026/1030/28040.html": "m09",
    "/safe/2026/0929/27948.html": "m08", "/safe/2026/0828/27815.html": "m07",
}
LISTS = {"/safe/sjjd/index.html": "list.html", "/safe/sjjd/index_2.html": "list_2.html"}


def test_backfill_takes_the_newest_release_of_each_period(tmp_path) -> None:
    store = MacroStore(tmp_path / "s.sqlite")
    site = Site(LISTS, ARTICLES)
    now = datetime(2026, 12, 4, 9, tzinfo=CST)
    safe.collect("balance_of_payments", store, site, now=now)
    assert store.periods("balance_of_payments") == {"2026Q1", "2026Q2", "2026Q3"}
    assert "/safe/2026/0814/27779.html" not in site.calls  # the superseded preliminary table is not fetched
    q2 = {r.series_key: r.value for r in store.read("balance_of_payments", limit_periods=3) if r.period == "2026Q2"}
    assert q2["1_cny"] == 13243
    first_page = Site({"/safe/sjjd/index.html": "list.html"}, ARTICLES)
    safe.collect("bop_goods_services", store, first_page, now=now)
    assert store.periods("bop_goods_services") == {"2026-10", "2026-09", "2026-08"}


def test_revision_arrives_after_preliminary_and_old_release_never_overwrites(tmp_path) -> None:
    store = MacroStore(tmp_path / "s.sqlite")
    only_prelim = {k: v for k, v in ARTICLES.items() if k != "/safe/2026/0929/27942.html"}
    now = datetime(2026, 9, 1, tzinfo=CST)
    first = Site({"/safe/sjjd/index.html": "list_2.html", "/safe/sjjd/index_2.html": "list_3.html"}, only_prelim)
    safe.collect("balance_of_payments", store, first, now=now)
    value = lambda: {  # noqa: E731
        r.series_key: r.value for r in store.read("balance_of_payments", limit_periods=5) if r.period == "2026Q2"
    }["1_cny"]
    assert value() == 13337
    # the revised table is published (page 0 now lists it above the preliminary one)
    second = Site(LISTS, ARTICLES)
    counts = safe.collect("balance_of_payments", store, second, now=now + timedelta(days=30))
    assert counts["revised"] > 0 and value() == 13243
    rows = [r for r in store.read("balance_of_payments", limit_periods=3) if r.series_key == "1_cny" and r.period == "2026Q2"]
    assert rows[0].revision_status == "修订"
    # a later run sees the old preliminary release again but must not apply it
    third = Site(LISTS, ARTICLES)
    again = safe.collect("balance_of_payments", store, third, now=now + timedelta(days=60))
    assert again == {"inserted": 0, "revised": 0, "unchanged": 0} and value() == 13243
    assert "/safe/2026/0814/27779.html" not in third.calls


def test_collector_records_failures_and_tool_output(tmp_path) -> None:
    store = MacroStore(tmp_path / "t.sqlite")
    clock = lambda: datetime(2026, 12, 4, 9, tzinfo=CST)  # noqa: E731
    collector = MacroCollector(store, lambda spec, kwargs: [], now=clock, http=Site(LISTS, ARTICLES))
    assert collector.collect("balance_of_payments")["ok"] is True
    assert MacroCollector(store, lambda spec, kwargs: [], now=clock,
                          http=Site({"/safe/sjjd/index.html": "list.html"}, ARTICLES)).collect("bop_goods_services")["ok"]
    broken = MacroCollector(
        MacroStore(tmp_path / "b.sqlite"), lambda s, k: [], now=clock, http=lambda h, p: "<html></html>"
    ).collect("bop_goods_services")
    assert broken["ok"] is False and broken["error"] == "empty_list"
    from chives_data.service import GatewayService

    service = GatewayService(macro_store=store)
    result = service.call("market_macro", {"indicator": "balance_of_payments", "limit": 1, "series": "1.A.a_"})
    record = result["data"]["records"][0]
    assert result["status"] == "ok" and record["period"] == "2026Q3" and record["1.A.a_cny"] == 23743
    assert record["release"]["publisher"] == "国家外汇管理局" and result["as_of"].startswith("2026-09")
    month = service.call("market_macro", {"indicator": "bop_goods_services", "limit": 1, "series": "0_cny"})
    assert month["data"]["records"][0]["0_cny"] == 5784
