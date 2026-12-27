from datetime import date
from unittest.mock import Mock
import pytest
from chives_data.service import GatewayService


@pytest.mark.parametrize("key,method,field,value", [
    ("baidu","baidu_valuation","date","value"),
    ("legu","index_valuation","日期","指数"),
])
def test_adapter_accepts_dates_without_exposing_rows(key,method,field,value):
    gateway=GatewayService()
    setattr(gateway.company_sources,method,Mock(return_value=[
        {field: date(2025,1,1), value: 0, "private":"hidden"},
        {field: date(2025,1,2), value: float("nan")},
        {field: None, value: 3},
        {field: "", value: None},
    ]))
    result=gateway.call("free_adapter_probe",{"adapter":key})
    assert result["status"]=="ok" and result["data"]=={"count":1}
    assert "hidden" not in str(result)


def test_adapter_rejects_arbitrary_parameters_and_hides_errors():
    g=GatewayService()
    g.risk.sources.sz_names=Mock(side_effect=RuntimeError("private-example"))
    for args in [{},{"adapter":"szse","url":"https://invalid.test"},{"adapter":[]},{"adapter":"other"}]:
        assert g.call("free_adapter_probe",args)["status"]=="unavailable"
    g.risk.sources.sz_names.assert_not_called()
    result=g.call("free_adapter_probe",{"adapter":"szse"})
    assert result["status"]=="unavailable" and "private-example" not in str(result)


def test_hkex_keeps_stale_flag():
    g=GatewayService()
    g.public.hk_announcements=Mock(return_value={"status":"partial","stale":True,"as_of":"2025-04-03",
        "data":{"announcements":[{"id":"123","title":"sample"}]}})
    result=g.call("free_adapter_probe",{"adapter":"hkex"})
    assert result["stale"] and result["status"]=="partial" and result["data"]["count"]==1


def test_hf_inventory_is_local_and_tracks_holes(tmp_path, monkeypatch):
    import gzip
    import hashlib
    import json
    import duckdb
    from chives_data import history_coverage as coverage
    monkeypatch.setattr(coverage, "ROOT", tmp_path)
    (tmp_path / "config").mkdir()
    days = ["2022-01-02", "2025-01-02", "2025-01-03", "2025-01-06"]
    (tmp_path / "config/trade_calendar.json").write_text(json.dumps(days))
    root = tmp_path / "runtime/research-factors"
    books = root / "hf-books"
    (books / "refined").mkdir(parents=True)
    (root / "flow").mkdir()
    data = gzip.compress(b'[["600519.SH"]]')
    index = {d: dict(rows=1, sha256=hashlib.sha256(data).hexdigest()) for d in days}
    (books / "index.json").write_text(json.dumps(index))
    for d in days:
        (books / (d + ".json.gz")).write_bytes(data)
    (books / "refined/index.json").write_text(json.dumps({days[2]:dict(index[days[2]],original=1,added=0)}))
    with duckdb.connect() as con:
        con.execute("copy (select '2025-01-02' date_key, '600519.SH' wind_code, 1 n_trades, 1.0 amount) "
                    "to ? (format parquet)", [str(root / "flow/2025-01-03.parquet")])
        con.execute("copy (select '2025-01-02' as date,'600519.SH' wind_code,1 samples) "
                    "to ? (format parquet)", [str(root / "opening-profile.parquet")])
    (root / "flow/2025-01-02.parquet").write_bytes(b"bad")
    result = coverage.inventory("2025-01-06")
    assert result["total"] == 2 and result["start"] == days[1] and result["end"] == days[2]
    assert result["books"] == result["profile"] == {"days":1,"gap":days[2]}
    assert result["flow"] == {"days":0,"gap":days[2]}
    assert GatewayService().call("free_adapter_probe", {"adapter":"hf_local","path":"private"})["status"] == "unavailable"
