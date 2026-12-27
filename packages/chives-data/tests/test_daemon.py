from __future__ import annotations

import json
import urllib.request

import pytest

from chives_data.daemon import GatewayDaemon
from chives_data.mcp_server import fetch_tools, forward_call
from fakes import FakeSources, make_service, tencent_fixture_rows

EXPECTED_TOOLS = {
    "public_market_data",
    "market_history_factors",
    "market_macro",
    "policy_events",
    "company_risk",
    "market_quote",
    "market_bars",
    "market_intraday",
    "market_global",
    "market_overview",
    "market_movers",
    "market_limit_pool",
    "market_sectors",
    "market_fund_flow",
    "market_trading_activity",
    "market_northbound",
    "company_search",
    "company_financials",
    "company_valuation",
    "company_consensus",
    "company_reports",
    "company_earnings",
    "company_holders",
    "company_profile",
    "news",
    "company_announcements",
    "convertible_bonds",
}


def _daemon() -> tuple[GatewayDaemon, FakeSources]:
    sources = FakeSources()
    sources.quote_tencent = tencent_fixture_rows()
    service = make_service(sources)
    return GatewayDaemon(service, port=0).start(), sources


def _get(port: int, path: str) -> dict:
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
        f"http://127.0.0.1:{port}{path}", timeout=5
    ) as response:
        return json.loads(response.read().decode("utf-8"))


def test_daemon_serves_call_tools_and_health():
    daemon, _ = _daemon()
    try:
        payload = forward_call("market_quote", {"codes": ["600000"]}, port=daemon.port)
        assert payload["status"] == "ok"
        tools = _get(daemon.port, "/v1/tools")["tools"]
        assert {tool["name"] for tool in tools} == EXPECTED_TOOLS
        health = _get(daemon.port, "/health")
        assert health["status"] == "ok"
        assert health["upstreams"]
    finally:
        daemon.stop()


def test_daemon_refuses_non_loopback_binding():
    with pytest.raises(ValueError):
        GatewayDaemon(port=0, host="0.0.0.0")


def test_daemon_unknown_tool_returns_unavailable_envelope():
    daemon, _ = _daemon()
    try:
        payload = forward_call("unknown_tool", {}, port=daemon.port)
        assert payload["status"] == "unavailable"
        assert "未知工具" in payload["message"]
    finally:
        daemon.stop()


def test_forwarding_layer_when_daemon_is_down():
    payload = forward_call("market_quote", {"codes": ["600000"]}, port=1, timeout=0.2)
    assert payload["status"] == "unavailable"
    assert payload["message"] == "数据服务没有启动"


def test_fetch_tools_falls_back_to_static_list_when_daemon_is_down():
    tools = fetch_tools(port=1, timeout=0.2)
    assert {tool["name"] for tool in tools} == EXPECTED_TOOLS


def test_forwarder_reports_a_slow_daemon_as_slow_not_as_down():
    import socket
    import threading

    from chives_data.mcp_server import TIMEOUT_MESSAGE, forward_call

    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    port = listener.getsockname()[1]
    held = []
    threading.Thread(target=lambda: held.append(listener.accept()), daemon=True).start()
    try:
        payload = forward_call("market_quote", {"codes": ["600519"]}, port=port, timeout=0.3)
    finally:
        listener.close()
    assert payload["status"] == "unavailable"
    assert payload["message"] == TIMEOUT_MESSAGE


def test_warm_up_calls_each_slow_tool_and_survives_errors():
    from chives_data import daemon as daemon_module

    calls = []

    class Service:
        def call(self, tool, args):
            calls.append((tool, args))
            raise RuntimeError("upstream down")

    daemon_module.warm_up(Service())  # must not raise
    assert [tool for tool, _ in calls] == [tool for tool, _ in daemon_module.WARM_UP_CALLS]


@pytest.mark.parametrize("error", [BrokenPipeError, ConnectionResetError, ConnectionAbortedError, ValueError])
def test_gateway_disconnect(monkeypatch, error):
    from http.server import BaseHTTPRequestHandler
    from chives_data.daemon import _Handler

    def interrupted(self):
        raise error()

    monkeypatch.setattr(BaseHTTPRequestHandler, "handle", interrupted)
    request = _Handler.__new__(_Handler)
    if error is ValueError:
        with pytest.raises(ValueError):
            request.handle()
    else:
        request.handle()
        assert request.close_connection


def test_daily_failure_correlates_only_the_two_attempts(monkeypatch):
    from chives_data.transport import UpstreamTimeout
    monkeypatch.delenv("CN_DAILY_STORE_DB", raising=False)
    fake = FakeSources()
    service = make_service(fake)
    seen = set()
    with GatewayDaemon(service, port=0) as daemon:
        for error, reason, label in [(None,"没有 K 线数据","EmptyRange"),
                                     (UpstreamTimeout(),"超时","Timeout"),
                                     (ValueError("private-detail"),"读取失败","ReadFailure")]:
            fake.sina_daily_error = error
            result = forward_call("market_bars", dict(code="600519", start="2026-11-01",
                                  end="2026-11-10"), port=daemon.port)
            assert result["status"] == "unavailable" and reason in result["message"]
            recent = service.health()["recent"][-2:]
            key = recent[0]["query_id"]
            assert key in result["message"] and key not in seen
            seen.add(key)
            assert recent[1]["query_id"] == key
            assert [e["error"] for e in recent] == [label, "EmptyRange"]
            assert not any(e["ok"] for e in recent)
            assert "600519" not in str(recent) and "private-detail" not in str((result,recent))


def test_forwarder_reports_truncated_response(monkeypatch):
    import http.client
    from unittest.mock import MagicMock
    opener = MagicMock()
    opener.open.return_value.__enter__.return_value.read.side_effect = http.client.IncompleteRead(b"x", 2)
    monkeypatch.setattr("chives_data.mcp_server._opener", lambda: opener)
    answer = forward_call("market_bars", {})
    assert answer["status"] == "unavailable" and "传输中断" in answer["message"]


def test_history_factors_exclude_session_and_do_not_mix_market_or_fetch(tmp_path, monkeypatch):
    import duckdb
    from pathlib import Path
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "cn-l2-mcp/src"))
    from cn_l2_mcp import service
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    monkeypatch.setattr(service, "_connect", lambda: pytest.fail("unexpected network"))
    root = tmp_path / "runtime/research-factors"
    (root / "flow").mkdir(parents=True)
    duckdb.execute(f"""copy (select * from (values
        ('2024-01-02','600519.SH',1), ('2024-01-03','600519.SH',2))
        t(date,code,ret1)) to '{root}/daily.parquet' (format parquet)""")
    duckdb.execute(f"""copy (select * from (values
        ('2024-01-02','600519.SH',10), ('2024-01-02','600519.SZ',99), ('2024-01-03','600519.SH',88))
        t(date,wind_code,amount)) to '{root}/flow/2024-01-02.parquet' (format parquet)""")
    duckdb.execute("""copy (select '2024-01-02' as trade_date, '600519.SH' as wind_code,
        'amount' as reason, 10::double as daily_open, true as review_only, 10::double as price,
        9 as low, 11 as high, 200 as volume_shares, 2000 as amount,
        'BaoStock-private-audit/5m-unadjusted/' || repeat('a',64) as source)
        to ? (format parquet)""", [str(root / "opening-review.parquet")])
    daemon, _ = _daemon()
    try:
        def read(day, code="600519.SH", **extra):
            return forward_call("market_history_factors", {"code": code, "date": day, **extra}, port=daemon.port)
        r = read("2024-01-03")
        assert r["status"] == "partial" and r["data"]["research_only"]
        assert r["data"]["records"]["daily"][0]["ret1"] == 1
        assert r["data"]["records"]["flow"] == [{"date":"2024-01-02","wind_code":"600519.SH","amount":10}]
        diagnostic, = r["data"]["records"]["opening-review"]
        assert diagnostic["independent_0935"]["shares"] == 200
        assert "source" not in diagnostic["independent_0935"] and not diagnostic["eligible_for_fill"]
        assert "opening-review" not in read("2024-01-04")["data"]["records"]
        assert "flow" not in read("2024-01-04")["data"]["records"]
        assert read("2024-01-02")["status"] == "unavailable"
        assert read("2099-01-01")["status"] == "unavailable"
        assert read("2024-01-03","600519")["status"] == "unavailable"
        assert read("2024-01-03",path="/tmp/other")["status"] == "unavailable"
        assert str(root) not in json.dumps(r)
    finally:
        daemon.stop()
