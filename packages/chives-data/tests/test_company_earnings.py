from __future__ import annotations

import pytest

from fakes import FakeCompanySources, company_fixture, make_service


def _service() -> tuple:
    company = FakeCompanySources()
    company.earnings_rows["forecast"] = company_fixture("yjyg.json")
    company.earnings_rows["express"] = company_fixture("yjkb.json")
    company.earnings_rows["report"] = company_fixture("yjbb.json")
    company.schedule_rows = company_fixture("yysj.json")
    return make_service(company_sources=company), company


def test_forecast_events_keep_the_original_range_and_are_untrusted():
    service, _ = _service()
    payload = service.call(
        "company_earnings", {"kind": "forecast", "period": "2026-09-30", "code": "688827", "limit": 2}
    )
    assert payload["status"] == "ok"
    data = payload["data"]
    assert data["untrusted_text"] is True
    first = data["events"][0]
    assert first["code"] == "688827.SH"
    assert first["change_pct_mid"] == pytest.approx(47.77)
    assert first["change_pct_min"] == pytest.approx(37.65)
    assert first["change_pct_max"] == pytest.approx(57.89)
    assert first["forecast_mid_yuan"] == pytest.approx(73_000_000.0)
    assert payload["basis"][0]["field"] == "change_pct_mid"


def test_express_and_report_events_use_yuan_and_percent():
    service, _ = _service()
    express = service.call(
        "company_earnings", {"kind": "express", "period": "2026-09-30", "code": "688235"}
    )
    assert express["status"] == "ok"
    row = express["data"]["events"][0]
    assert row["revenue_yuan"] == pytest.approx(34_993_317_000.0)
    assert row["net_profit_yoy_pct"] == pytest.approx(431.805, abs=0.01)

    report = service.call(
        "company_earnings", {"kind": "report", "period": "2026-09-30", "code": "874923"}
    )
    assert report["status"] == "ok"
    row = report["data"]["events"][0]
    assert row["code"] == "874923.BJ"
    assert row["revenue_yuan"] == pytest.approx(1_189_688_332.77)


def test_beijing_express_queries_security_and_period_without_market_filter(monkeypatch):
    import json

    from chives_data.company_sources import CompanySources

    service, company = _service()
    request = CompanySources(service.governor)

    def upstream(host, path, *, params):
        assert host == "datacenter-web.eastmoney.com" and path == "/api/data/v1/get"
        assert params["reportName"] == "RPT_FCI_PERFORMANCEE"
        assert params["filter"] == """(SECURITY_CODE="920427")(REPORT_DATE='2025-12-31')"""
        row = {"SECUCODE": "920427.BJ", "SECURITY_CODE": "920427",
               "REPORT_DATE": "2025-12-31 00:00:00", "NOTICE_DATE": "2026-02-27 00:00:00",
               "TOTAL_OPERATE_INCOME": 94569543.44, "PARENT_NETPROFIT": -11948695.01}
        return json.dumps({"success": True, "result": {"data": [
            {**row, "REPORT_DATE": "2024-12-31"}, row,
        ]}})

    monkeypatch.setattr(service.governor, "request", upstream)
    monkeypatch.setattr(company, "beijing_earnings_express", request.beijing_earnings_express, raising=False)
    payload = service.call("company_earnings", {
        "code": "920427", "kind": "express", "period": "2025-12-31",
    })
    assert payload["status"] == "ok"
    assert payload["data"]["count"] == 1
    row = payload["data"]["events"][0]
    assert (row["code"], row["announce_date"]) == ("920427.BJ", "2026-02-27")
    assert (row["revenue_yuan"], row["net_profit_yuan"]) == (94569543.44, -11948695.01)
    assert row["unconfirmed_upstream"]["净利润-季度环比增长"] is None


def test_market_express_keeps_beijing_rows_and_marks_missing_market(monkeypatch):
    service, company = _service()
    beijing = {"股票代码": "920427", "股票简称": "华维设计", "公告日期": "2026-10-29"}
    monkeypatch.setattr(company, "beijing_earnings_express", lambda code, period: [beijing])
    arguments = {"kind": "express", "period": "2026-09-30", "limit": 200}
    payload = service.call("company_earnings", arguments)
    assert payload["status"] == "ok"
    assert any(row["code"] == "920427.BJ" for row in payload["data"]["events"])

    service, company = _service()

    def unavailable_source(code, period):
        raise RuntimeError("upstream unavailable")

    monkeypatch.setattr(company, "beijing_earnings_express", unavailable_source)
    payload = service.call("company_earnings", arguments)
    assert payload["status"] == "partial"
    assert payload["missing"][0]["item"] == "BJ"
    assert payload["data"]["events"]


def test_schedule_returns_the_current_planned_date():
    service, _ = _service()
    payload = service.call(
        "company_earnings", {"kind": "schedule", "period": "2026-09-30", "code": "002107"}
    )
    assert payload["status"] == "ok"
    row = payload["data"]["items"][0]
    assert row["first_scheduled_date"] == "2026-10-10"
    assert row["current_scheduled_date"] == "2026-10-10"
    assert row["actual_disclosure_date"] == "2026-10-10"


def test_missing_code_or_failed_table_is_unavailable():
    service, company = _service()
    payload = service.call(
        "company_earnings", {"kind": "forecast", "period": "2026-09-30", "code": "600519"}
    )
    assert payload["status"] == "unavailable"
    company.earnings_error = RuntimeError("boom")
    assert service.call("company_earnings", {"kind": "report", "period": "2026-09-30"})["status"] == "unavailable"


def test_earnings_argument_errors():
    service, _ = _service()
    for args in (
        {"kind": "xx"},
        {"kind": "forecast", "period": "2026-02-30"},
        {"kind": "forecast", "limit": 0},
        {"kind": "forecast", "code": "AAPL"},
    ):
        payload = service.call("company_earnings", args)
        assert payload["status"] == "unavailable", args
        assert payload["message"]
