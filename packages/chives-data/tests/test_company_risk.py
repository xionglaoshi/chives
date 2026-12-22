from __future__ import annotations

import pytest

from chives_data.risk_service import MAX_CODES, st_status
from chives_data.service import GatewayService


class FakeLists:
    """Stands in for the exchange lists; `broken` names methods that fail."""

    def __init__(self, broken: set[str] | None = None) -> None:
        self.broken = broken or set()
        self.calls: list[str] = []

    def _go(self, name: str, rows):
        self.calls.append(name)
        if name in self.broken:
            raise ConnectionError("reset")
        return rows

    def sh_names(self):
        return self._go("sh_names", [
            {"code": "600519", "name": "贵州茅台", "listed": "2001-08-27"},
            {"code": "600001", "name": "*ST某某", "listed": "1998-01-22"},
            {"code": "688001", "name": "华兴源创", "listed": "2019-07-22"},
        ])

    def sz_names(self):
        return self._go("sz_names", [
            {"code": "000001", "name": "平安银行", "listed": "1991-04-03"},
            {"code": "000002", "name": "万  科Ａ", "listed": "1991-01-29"},
            {"code": "000333", "name": "ST 样本", "listed": "2000-01-01"},
            {"code": "300999", "name": "样本退", "listed": "2020-01-01"},
        ])

    def bj_names(self):
        return self._go("bj_names", [{"code": "920001", "name": "北证样本", "listed": "2021-11-15"}])

    def sh_delist(self):
        return self._go("sh_delist", [
            {"code": "600002", "name": "齐鲁退市", "listed": "1998-04-08", "date": "2006-04-24", "kind": "暂停上市日期"},
        ])

    def sz_delist(self):
        return self._go("sz_delist", [
            {"code": "000004", "name": "国华退", "listed": "1990-12-01", "date": "2026-07-14", "kind": "终止上市日期"},
        ])


def call(lists: FakeLists, codes) -> dict:
    return GatewayService(risk_sources=lists).call("company_risk", {"codes": codes})


def by_code(result: dict) -> dict:
    return {item["code"]: item for item in result["data"]["items"]}


def test_name_prefix_rules() -> None:
    assert st_status("*ST某某") == "*ST" and st_status("ST 样本") == "ST" and st_status("SST样本") == "ST"
    assert st_status("S*ST样本") == "*ST" and st_status("样本退") == "退市整理期"
    assert st_status("万  科Ａ") == "正常"


def test_status_and_delist_hits() -> None:
    result = call(FakeLists(), ["600519", "sz000002", "600001.SH", "000333", "300999", "000004", "600002"])
    items = by_code(result)
    assert result["status"] == "ok"
    assert items["600519.SH"]["st_status"] == "正常" and items["600519.SH"]["delist_list_hit"] is False
    assert items["000002.SZ"]["name"] == "万科Ａ" and items["000002.SZ"]["st_status"] == "正常"
    assert items["600001.SH"]["st_status"] == "*ST" and items["000333.SZ"]["st_status"] == "ST"
    assert items["300999.SZ"]["st_status"] == "退市整理期"
    gone = items["000004.SZ"]
    assert gone["st_status"] == "已退市" and gone["delist_list_hit"] is True
    assert gone["delist_date"] == "2026-07-14" and gone["delist_date_kind"] == "终止上市日期" and gone["delist_list"] == "深交所"
    assert items["600002.SH"]["delist_date_kind"] == "暂停上市日期"
    for item in items.values():
        assert item["risk_reason"] == "未核验" and item["regulatory_actions"] == "未核验"
    assert "未核验" in result["data"]["verified_scope"] and result["as_of"] == result["data"]["lists_fetched_at"]


def test_unknown_code_is_not_reported_as_normal() -> None:
    result = call(FakeLists(), ["600519", "600999"])
    item = by_code(result)["600999.SH"]
    assert result["status"] == "partial" and item["data_status"] == "not_found" and item["st_status"] is None
    assert any(m["item"] == "600999.SH" for m in result["missing"])


def test_one_exchange_failing_marks_only_its_codes_unavailable() -> None:
    result = call(FakeLists({"sz_names"}), ["600519", "000001"])
    items = by_code(result)
    assert result["status"] == "partial"
    assert items["600519.SH"]["st_status"] == "正常"
    assert items["000001.SZ"]["data_status"] == "unavailable" and items["000001.SZ"]["st_status"] is None
    assert items["000001.SZ"]["delist_list_hit"] is None


def test_beijing_has_no_delist_list() -> None:
    result = call(FakeLists(), ["920001"])
    item = by_code(result)["920001.BJ"]
    assert item["st_status"] == "正常" and item["delist_list_hit"] is None
    assert any(m["field"] == "delist_list_hit" for m in result["missing"]) and result["status"] == "partial"


def test_all_lists_failing_is_unavailable_not_normal() -> None:
    lists = FakeLists({"sh_names", "sz_names", "bj_names"})
    result = call(lists, ["600519"])
    assert result["status"] == "unavailable" and "无风险" in result["message"]
    assert lists.calls.count("sh_names") == 2  # one retry per failing list


def test_transient_failure_is_retried() -> None:
    class Flaky(FakeLists):
        def bj_names(self):
            self.calls.append("bj_names")
            if self.calls.count("bj_names") == 1:
                raise ConnectionError("reset")
            return [{"code": "920001", "name": "北证样本", "listed": "2021-11-15"}]

    result = call(Flaky(), ["920001"])
    assert by_code(result)["920001.BJ"]["data_status"] == "ok"


@pytest.mark.parametrize("codes", [[], "600519", list(range(3)), ["600519"] * 0, [f"{600000 + i}" for i in range(MAX_CODES + 1)],
                                   ["000300"], ["abc"]])
def test_bad_input_is_rejected(codes) -> None:
    assert call(FakeLists(), codes)["status"] == "unavailable"


def test_duplicates_collapse_and_lists_are_cached() -> None:
    lists = FakeLists()
    service = GatewayService(risk_sources=lists)
    first = service.call("company_risk", {"codes": ["600519", "600519.SH", "sh600519"]})
    assert first["data"]["count"] == 1
    service.call("company_risk", {"codes": ["000001"]})
    assert lists.calls.count("sh_names") == 1


def test_failed_lists_retry_after_one_minute():
    tick = [0.]
    lists = FakeLists({"sz_names"})
    service = GatewayService(risk_sources=lists, clock=lambda: tick[0])
    def query():
        return service.call("company_risk", {"codes": ["000001"]})
    assert query()["status"] == "partial"
    lists.broken.clear()
    tick[0] = 59
    assert query()["status"] == "partial"
    tick[0] = 60
    assert query()["status"] == "ok"
    tick[0] = 125
    assert query()["status"] == "ok"
    assert lists.calls.count("sh_names") == 2


def test_current_list_does_not_reuse_indefinite_provider_cache(monkeypatch):
    from functools import lru_cache
    import akshare
    import pandas as pd
    from chives_data.risk_service import RiskSources
    name = ["样本"]
    @lru_cache()
    def provider(symbol):
        return pd.DataFrame([{"A股代码":"000001", "A股简称":name[0]}])
    provider(symbol="A股列表")
    name[0] = "*ST样本"
    monkeypatch.setattr(akshare,"stock_info_sz_name_code",provider)
    class Direct:
        def run_external(self, host, fn, **options):
            return fn()
    assert RiskSources(Direct()).sz_names()[0]["name"] == "*ST样本"
    assert provider.cache_info().currsize == 1


def test_risk_preserves_stale_flag(monkeypatch):
    import chives_data.risk_service as risk
    tick = [0.]
    service = GatewayService(risk_sources=FakeLists(), clock=lambda: tick[0])
    first = service.call("company_risk", {"codes":["600519"]})
    assert not first["stale"]
    tick[0] = risk.RISK_TTL + 1
    def fail(*args):
        raise TimeoutError()
    monkeypatch.setattr(risk, "build_snapshot", fail)
    second = service.call("company_risk", {"codes":["600519"]})
    assert second["stale"] and second["as_of"] == first["as_of"]
