from __future__ import annotations

import glob
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from chives_data import macro_pboc as pboc
from chives_data.macro_collect import MacroCollector
from chives_data.macro_store import MacroStore

FIX = Path(__file__).parent / "fixtures" / "macro" / "pboc"
CST = timezone(timedelta(hours=8))


def text(name: str) -> str:
    return (FIX / f"{name}.txt").read_text(encoding="utf-8")


def values(name: str) -> dict[str, float]:
    return {o.series_key: o.value for o in pboc.parse_report(text(name)).observations}


def test_every_sample_parses_with_the_full_series_set() -> None:
    files = sorted(glob.glob(str(FIX / "*.txt")))
    assert len(files) == 14
    keys = None
    for path in files:
        parsed = pboc.parse_report(Path(path).read_text(encoding="utf-8"))
        current = {o.series_key for o in parsed.observations}
        assert len(parsed.observations) == 48 and len(current) == 48
        keys = keys or current
        assert current == keys


def test_october_values_match_the_published_text() -> None:
    v = values("2026年10月")
    assert v["sf_stock"] == 4691600 and v["sf_stock_yoy"] == 7.2
    assert v["sf_flow_ytd"] == 286100 and v["sf_flow_ytd_vs_prior"] == -22900
    assert v["sf_flow_ytd_trust"] == -1798 and v["sf_flow_ytd_trust_vs_prior"] == -3958
    assert v["sf_flow_ytd_loan_rmb_vs_prior"] == -36100
    assert v["sf_stock_trust_yoy"] == -0.6
    assert v["m2_balance"] == 3590600 and v["m1_yoy"] == 4.4 and v["m0_yoy"] == 10.7
    assert v["deposit_rmb_balance"] == 3506500 and v["loan_rmb_all_ytd"] == 114200


def test_period_published_time_and_wording_variants() -> None:
    assert pboc.parse_report(text("2026年一季度")).period == "2026-03"
    assert pboc.parse_report(text("2026年上半年")).period == "2026-06"
    assert pboc.parse_report(text("2025年前三季度")).period == "2025-09"
    annual = pboc.parse_report(text("2025年"))
    assert annual.period == "2025-12" and annual.published_at == "2026-01-15T14:59:40+08:00"
    january = values("2026年1月")
    assert january["sf_flow_ytd"] == 72200 and january["sf_flow_ytd_vs_prior"] == 1662
    assert values("2026年5月")["sf_stock_entrust_yoy"] == 0  # 同比持平


def test_missing_field_is_a_parse_error_not_partial_output() -> None:
    broken = text("2026年10月").replace("狭义货币(M1)余额116.9万亿元，同比增长4.4%。", "")
    with pytest.raises(pboc.PbocParseError) as error:
        pboc.parse_report(broken)
    assert error.value.code == "missing:m1"
    with pytest.raises(pboc.PbocParseError):
        pboc.parse_report(text("2026年10月").replace("三、广义货币增长7.1%\n", ""))
    with pytest.raises(pboc.PbocParseError):
        pboc.parse_report("乱七八糟\n不是时间\n正文")


def test_discovery_and_extraction_from_html_fixtures() -> None:
    links = pboc.list_reports((FIX / "list.html").read_text(encoding="utf-8"))
    assert [link.period for link in links][:3] == ["2026-10", "2026-09", "2026-08"]
    assert len({link.period for link in links}) == len(links) == 14
    assert links[0].path.startswith("/diaochatongjisi/")
    extracted = pboc.extract_report((FIX / "page_2026-10.html").read_text(encoding="utf-8"))
    assert extracted.split("\n", 2)[0] == "2026年10月金融统计数据报告"
    assert pboc.parse_report(extracted).observations == pboc.parse_report(text("2026年10月")).observations
    with pytest.raises(pboc.PbocParseError):
        pboc.extract_report("<html><body>none</body></html>")


def make_get(pages: dict[str, str]):
    calls: list[str] = []

    def get(host: str, path: str) -> str:
        assert host == pboc.HOST
        calls.append(path)
        return pages[path]

    get.calls = calls  # type: ignore[attr-defined]
    return get


def pages_for(periods: int) -> dict[str, str]:
    listing = (FIX / "list.html").read_text(encoding="utf-8")
    links = pboc.list_reports(listing)
    sample = (FIX / "page_2026-10.html").read_text(encoding="utf-8")
    pages = {pboc.LIST_PATH: listing}
    for link in links[:periods]:
        # reuse the one real page body, retitled so each link parses as its own period
        title = link.title
        pages[link.path] = sample.replace("2026年10月金融统计数据报告", title)
    return pages


def test_collect_backfills_then_only_fetches_new_reports(tmp_path) -> None:
    store = MacroStore(tmp_path / "m.sqlite")
    pages = pages_for(14)
    get = make_get(pages)
    now = datetime(2026, 12, 4, 9, 0, tzinfo=CST)
    counts = pboc.collect(store, get, now=now)
    assert counts["inserted"] == 14 * 48 and len(get.calls) == 15
    rows = store.read("social_financing", limit_periods=3)
    assert {r.period for r in rows} == {"2026-10", "2026-09", "2026-08"}
    assert all(r.backfill and r.published_at_basis == "official" for r in rows)
    release = store.releases("social_financing", ["2026-10"])["2026-10"]
    assert release["publisher"] == "中国人民银行" and release["url"].startswith("https://www.pbc.gov.cn/")
    get.calls.clear()
    again = pboc.collect(store, get, now=now + timedelta(hours=12))
    assert again == {"inserted": 0, "revised": 0, "unchanged": 0} and get.calls == [pboc.LIST_PATH]
    # backfilled rows never appear in an as-of replay
    assert store.read("social_financing", limit_periods=3, as_of_visible=now + timedelta(days=1)) == []


def test_new_report_after_backfill_is_a_real_observation(tmp_path) -> None:
    store = MacroStore(tmp_path / "m.sqlite")
    pages = pages_for(14)
    listing = pages[pboc.LIST_PATH]
    first = dict(pages)
    first[pboc.LIST_PATH] = "".join(
        line for line in listing.splitlines(keepends=True) if "2026111317040354319" not in line
    )
    assert first[pboc.LIST_PATH] != listing
    now = datetime(2026, 11, 1, tzinfo=CST)
    pboc.collect(store, make_get(first), now=now)
    assert "2026-10" not in store.periods("social_financing")
    pboc.collect(store, make_get(pages), now=now + timedelta(days=13))
    fresh = store.read("social_financing", limit_periods=1, series="m2_balance")
    assert fresh and fresh[0].period == "2026-10" and not fresh[0].backfill and fresh[0].revision_status == "初值"


def test_collector_records_parse_failures_and_keeps_old_data(tmp_path) -> None:
    store = MacroStore(tmp_path / "m.sqlite")
    pages = pages_for(14)
    collector = MacroCollector(store, lambda spec, kwargs: [], now=lambda: datetime(2026, 12, 4, 9, tzinfo=CST),
                               http=make_get(pages))
    assert collector.collect("social_financing")["ok"] is True
    broken = {k: v.replace("广义货币", "货币") for k, v in pages.items()}
    broken[pboc.LIST_PATH] = pages[pboc.LIST_PATH] + "<a href=\"/x/new/index.html\" title=\"2026年11月金融统计数据报告\">x</a>"
    broken["/x/new/index.html"] = pages[next(k for k in pages if k != pboc.LIST_PATH)].replace(
        "2026年10月金融统计数据报告", "2026年11月金融统计数据报告"
    ).replace("广义货币", "货币")
    bad = MacroCollector(store, lambda spec, kwargs: [], now=lambda: datetime(2026, 12, 5, 9, tzinfo=CST),
                         http=make_get(broken))
    result = bad.collect("social_financing")
    assert result["ok"] is False and result["error"].startswith("missing:")
    assert "2026-11" not in store.periods("social_financing")
    assert store.run_state("social_financing").consecutive_failures == 1


def test_tool_returns_records_with_release_and_hides_no_unit(tmp_path) -> None:
    from chives_data.service import GatewayService

    store = MacroStore(tmp_path / "tool.sqlite")
    pboc.collect(store, make_get(pages_for(14)), now=datetime(2026, 12, 4, 9, tzinfo=CST))
    service = GatewayService(macro_store=store)
    result = service.call("market_macro", {"indicator": "social_financing", "limit": 2, "series": "m2_"})
    assert result["status"] == "ok"
    first = result["data"]["records"][0]
    assert first["period"] == "2026-10" and first["m2_balance"] == 3590600
    assert first["release"]["publisher"] == "中国人民银行" and first["published_at"].startswith("2026-11-13")
    assert result["data"]["units"]["m2_yoy"] == "%"
    catalog = service.call("market_macro", {})["data"]["indicators"]
    assert any(i["indicator"] == "social_financing" and i["latest_period"] == "2026-10" for i in catalog)
