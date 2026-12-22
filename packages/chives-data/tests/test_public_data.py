from chives_data import announcement
from chives_data.public_data import parse_bse_codes
from chives_data.service import GatewayService


def test_bse_legacy_quote_uses_only_current_code(monkeypatch):
    gateway = GatewayService()
    quoted = []

    def compute(codes):
        quoted.extend(row.canonical for row in codes)
        return {"status": "ok", "as_of": "2026-12-04", "data": {}, "stale": False}

    monkeypatch.setattr(gateway.public, "resolve_bse", lambda code: "920427.BJ" if code == "833427" else None)
    monkeypatch.setattr(gateway, "_quote_compute", compute)
    payload = gateway.call("market_quote", {"codes": ["833427.BJ", "920427.BJ", "833999.BJ"]})
    assert quoted == ["920427.BJ"]
    assert payload["status"] == "partial"
    assert payload["data"]["code_aliases"] == {"833427.BJ": "920427.BJ"}
    assert payload["missing"][0]["item"] == "833999.BJ"


def test_official_bse_mapping_preserves_both_codes():
    html = "<table><tr><td>206</td><td>华维设计</td><td>2021/2/5</td><td>833427</td><td>920427</td></tr></table>"
    assert parse_bse_codes(html) == [
        {"name": "华维设计", "listed": "2021/2/5", "old_code": "833427", "code": "920427.BJ"}
    ]


def test_hong_kong_pdf_uses_existing_reader():
    url = "https://www1.hkexnews.hk/listedco/listconews/sehk/2026/1204/2026120401692.pdf"
    assert announcement.resolve_pdf_url(url) == url


def test_public_errors_do_not_expose_requests(monkeypatch):
    import requests
    from chives_data import public_data
    for error,hint in [(requests.exceptions.SSLError,"TLS"),(requests.ReadTimeout,"超时"),
                       (requests.exceptions.ProxyError,"代理"),(requests.ConnectionError,"连接失败"),
                       (ValueError,"解析")]:
        def fail(*args,**kwargs):
            raise error("secret-in-url")
        monkeypatch.setattr(public_data.requests,"get",fail)
        result=GatewayService().call("public_market_data",dict(dataset="sec_filings",code="320193"))
        assert result["status"]=="unavailable"
        assert "sec_filings" in result["message"] and hint in result["message"]
        assert "secret-in-url" not in str(result)


def test_fred_status_is_preserved(monkeypatch):
    import httpx
    from chives_builtin import market
    async def fail(*args,**kwargs):
        request=httpx.Request("GET","https://example.invalid/?key=secret-in-url")
        httpx.Response(403,request=request).raise_for_status()
    monkeypatch.setattr(market,"macro_series",fail)
    result=GatewayService().call("public_market_data",dict(dataset="fred",code="DGS10"))
    assert "状态码 403" in result["message"] and "secret-in-url" not in str(result)


def test_nested_tls_conditions_are_distinct():
    import ssl
    import requests
    import httpx
    from urllib3.exceptions import MaxRetryError, SSLError
    from chives_data.public_data import failure_hint
    for error,hint in [(ssl.SSLEOFError,"意外中断"),(ssl.SSLCertVerificationError,"证书校验失败")]:
        cause=error(8,"private-host")
        retry=MaxRetryError(None,"secret-address",SSLError(cause))
        wrapped=requests.exceptions.SSLError(retry)
        connect=httpx.ConnectError("private-host")
        connect.__cause__=cause
        for exc in (wrapped,connect,cause):
            text=failure_hint(exc)
            assert hint in text and "secret" not in text and "private" not in text
    cycle=requests.exceptions.SSLError("private-host")
    cycle.__cause__=cycle
    assert failure_hint(cycle).startswith("TLS 连接失败")


def test_adapter_governor_hints_are_safe_and_distinct(monkeypatch):
    from chives_data.free_probes import check_adapter
    from chives_data.transport import CircuitOpen, HostNotAllowed, RateLimited, ResponseTooLarge, UpstreamTimeout

    gateway = GatewayService()
    for error, expected in [(CircuitOpen, "连续失败"), (HostNotAllowed, "允许"),
                            (RateLimited, "频率"), (ResponseTooLarge, "上限"), (UpstreamTimeout, "超时")]:
        def fail(exc=error):
            raise exc() from ValueError("private-network-detail")
        monkeypatch.setattr(gateway.risk.sources, "sz_names", fail)
        result = check_adapter(gateway, {"adapter": "szse"})
        assert result["status"] == "unavailable" and expected in result["message"]
        assert "private-network-detail" not in str(result)
