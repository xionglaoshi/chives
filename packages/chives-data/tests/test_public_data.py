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
