from cn_l2_mcp import service


def test_time_and_day_parsing():
    assert service._time_int("09:30") == 93000000
    assert service._time_int("093000") == 93000000
    assert service._time_int("09:30:00.001") == 93000001
    assert service._day("20241202") == "2024-12-02"
    assert service._day("2024-12-02") == "2024-12-02"


def test_code_pred_handles_suffix_and_bare_code():
    assert "600519%" in service._code_pred("600519")
    assert "600519.SH" in service._code_pred("600519.sh")
    try:
        service._code_pred("bad")
    except ValueError:
        pass
    else:
        raise AssertionError("invalid code accepted")


def test_archive_info_has_coverage_and_streams():
    result = service.archive_info()
    assert result["ok"] is True
    data = result["data"]
    assert data["coverage"]["trading_days"] == 2424
    assert set(data["streams"]) == {"quotes", "orders", "trades"}
    assert "复合" in result["data"]["usage"]["复合策略"]


def test_pressure_clock(monkeypatch, tmp_path):
    import duckdb
    import pytest
    from cn_l2_mcp.server import dispatch
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    path = tmp_path / "runtime/research-factors/opening-pressure.parquet"
    path.parent.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT '600519.SH' wind_code, '2024-01-03' AS date,
      93002000 observed_time, 3 spread_bps, 0.12 imbalance5, 300 depth5_shares) TO '{path}' (FORMAT PARQUET)""")
    def query(t):
        return dispatch("cn_l2_opening_pressure", dict(date="2024-01-03", code="600519", as_of=t))
    assert query("09:30:01.999")["status"] == "empty"
    assert query("09:30:02")["data"]["rows"][0]["depth5_shares"] == 300
    assert service._time_int(93002000) == 93002000
    with pytest.raises(ValueError):
        service._time_int("25:00")


def test_unavailable_flow(monkeypatch):
    class Broken:
        def execute(self, sql):
            raise OSError("offline")
        def close(self):
            pass
    monkeypatch.setattr(service, "_connect", Broken)
    assert not service.moneyflow("600519", "2024-01-03", "2024-01-03")["ok"]


def test_completed_session_only(tmp_path, monkeypatch):
    import duckdb
    from cn_l2_mcp.server import dispatch
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES ('600519.SH','2024-01-02'),
      ('600519.SH','2024-01-03')) t(code,date)) TO '{root}/daily.parquet' (FORMAT PARQUET)""")
    out = dispatch("cn_historical_factors", {"date": "2024-01-03", "code": "600519"})
    assert out["status"] == "partial"
    assert out["data"]["records"]["daily"] == [{"code": "600519.SH", "date": "2024-01-02"}]


def test_flow_cache_and_missing_day(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    def offline():
        raise OSError("offline")
    monkeypatch.setattr(service, "_connect", offline)
    root = tmp_path / "runtime/research-factors/flow"
    root.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT '2024-01-02' AS date, '600519.SH' wind_code,
      1 n_trades, 500000 amount, 500000 large_buy)
      TO '{root}/2024-01-02.parquet' (FORMAT PARQUET)""")
    r = service.moneyflow("600519.SH", "2024-01-02", "2024-01-03")
    assert r["status"] == "partial" and r["data"]["rows"][0]["main_net"] == 500000
    assert r["data"]["skipped"] == [{"date": "2024-01-03", "error": "OSError"}]
