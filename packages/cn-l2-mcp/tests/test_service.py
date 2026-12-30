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
    assert query("09:30:04.999")["status"] == "empty"
    assert query("09:31:00")["status"] == "ok"
    assert query("09:30:05")["data"]["rows"][0]["depth5_shares"] == 300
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


def test_opening_only_earliest_timestamp(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "HF", str(tmp_path))
    monkeypatch.setattr(service, "_connect", duckdb.connect)
    monkeypatch.setattr(service, "QUOTE_DEFAULT", ["wind_code", "time", "price"])
    folder = tmp_path / service._qdate("2024-01-10")
    folder.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES
      ('000001.SZ',93000000,100000),('000001.SZ',93003000,101000),
      ('000002.SZ',93001000,97000),('000002.SZ',93001000,98000),
      ('000002.SZ',93004000,99000)) t(wind_code,time,price))
      TO '{folder}/行情.parquet' (FORMAT PARQUET)""")
    single = service.opening_snapshot("2024-01-10", "000001.SZ")
    assert single["status"] == "ok" and single["data"]["snapshot_count"] == 1
    assert single["data"]["rows"][0]["price"] == 10
    dup = service.opening_snapshot("2024-01-10", "000002.SZ")
    assert dup["status"] == "partial" and dup["data"]["same_time_rows"] == 2
    assert {r["time_int"] for r in dup["data"]["rows"]} == {93001000}


def test_holder_disclosure_cutoff(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES
      ('600519.SH','2024-03-31','2024-04-16','total'),
      ('600519.SH','2024-03-31','2024-04-17','float'),
      ('600519.SH','2024-06-30','2024-04-12','total'))
      t(symbol,record_date,announce_date,holder_scope))
      TO '{root}/ownership.parquet' (FORMAT PARQUET)""")
    data = service.historical_factors('2024-04-17', '600519.SH')['data']['records']['ownership']
    assert len(data) == 1 and data[0]['announce_date'] == '2024-04-16'


def test_earnings_visibility_distinguishes_forecast_from_reports(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES
      ('600519.SH','2024-12-31','2024-10-11','forecast','EPS'),
      ('600519.SH','2024-12-31','2024-10-11','report',null),
      ('600519.SH','2024-09-30','2024-10-12','report',null))
      t(code,period_end,disclosed,event_type,indicator))
      TO '{root}/earnings-events.parquet' (FORMAT PARQUET)""")
    def rows(day):
        return service.historical_factors(day,'600519.SH')['data']['records']['earnings-events']
    assert not rows('2024-10-11')
    assert [r['event_type'] for r in rows('2024-10-12')] == ['forecast']
    assert [r['event_type'] for r in rows('2024-10-13')] == ['report', 'forecast']


def test_profile_requires_same_completed_bar(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES ('600519.SH','2024-01-02'),
      ('600519.SH','2024-01-03')) t(code,date)) TO '{root}/daily.parquet' (FORMAT PARQUET)""")
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES ('600519.SH','2024-01-02'),
      ('600519.SH','2024-01-04'),('600518.SH','2024-01-03')) t(wind_code,date))
      TO '{root}/opening-profile.parquet' (FORMAT PARQUET)""")
    def query(day):
        return service.historical_factors(day, "600519")["data"]
    assert "opening-profile" in query("2024-01-02")["missing"]
    assert query("2024-01-03")["records"]["opening-profile"] == [
        {"date": "2024-01-02", "wind_code": "600519.SH",
         "research_only": True, "eligible_for_fill": False}]
    assert "opening-profile" in query("2024-01-04")["missing"]
    duckdb.execute("""COPY (SELECT '2024-01-02' AS date,'600519.SH' AS code,
        100 AS samples,93000000 AS first_time,93457000 AS last_time,10.0 AS median_spread_bps,
        .1 AS mean_imbalance1,repeat('a',64) AS raw_sha256,true AS research_only,
        false AS eligible_for_fill) TO ? (FORMAT PARQUET)""", [str(root/"opening-quote-profile.parquet")])
    assert "opening-quote-profile" in query("2024-01-02")["missing"]
    observed, = query("2024-01-03")["records"]["opening-quote-profile"]
    assert observed["date"] == "2024-01-02" and observed["samples"] == 100
    assert observed["research_only"] and not observed["eligible_for_fill"]
    assert observed["limit_basis"] == "official_limit_missing"
    assert "opening-quote-profile" in query("2024-01-04")["missing"]


def test_remote_flow_never_merges_exchanges_and_matches_opening_buckets(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    monkeypatch.setattr(service, "HF", str(tmp_path))
    monkeypatch.setattr(service, "_connect", duckdb.connect)
    day = "2024-01-02"
    folder = tmp_path / service._qdate(day)
    folder.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES
        ('588000.SH',93000,10000,200000,'B',NULL),
        ('588000.SH',93500,10000,1000000,'S','T'),
        ('588000.SH',93300000,10000,50000,'S','C'),
        ('588000.SZ',93001000,10000,49999,'B','T'))
        t(wind_code,time,price,volume,bs_flag,trade_code))
        TO '{folder}/逐笔成交.parquet' (FORMAT PARQUET)""")
    assert service.moneyflow("588000", day, day)["status"] == "error"
    row = service.moneyflow("588000.SH", day, day)["data"]["rows"][0]
    assert row["wind_code"] == "588000.SH" and row["amount"] == 1200000
    assert row["open_large_buy"] == 200000 and row["open_xlarge_sell"] == 0
    assert row["main_net"] == -800000 and row["open_mid_sell"] == 0
    assert service.moneyflow("600519", day, day)["data"]["no_trade_records"] == [day]


def test_flow_mixed_market_range_and_missing_record(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors/flow"
    root.mkdir(parents=True)
    for day, suffix in (("2024-01-02", "SH"), ("2024-01-03", "SZ")):
        duckdb.execute(f"""COPY (SELECT '{day}' AS date, '588000.{suffix}' wind_code,
            1 n_trades, 12 amount, 12 small_buy) TO '{root}/{day}.parquet' (FORMAT PARQUET)""")
    assert service.moneyflow("588000", "2024-01-02", "2024-01-03")["status"] == "error"
    out = service.moneyflow("588000.SH", "2024-01-02", "2024-01-03")
    assert out["status"] == "partial"
    assert out["data"]["no_trade_records"] == ["2024-01-03"]
    assert out["data"]["days"] == 1


def test_mixed_archive_time_units(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "HF", str(tmp_path))
    monkeypatch.setattr(service, "_connect", duckdb.connect)
    monkeypatch.setattr(service, "QUOTE_DEFAULT", ["wind_code", "time", "price"])
    day = "2024-02-06"
    folder = tmp_path / service._qdate(day)
    folder.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT * FROM (VALUES
      ('601665.SH',92959,100000),('601665.SH',93001,101000),
      ('601665.SH',93001000,102000),('601665.SH',93500,103000),
      ('000001.SZ',93001023,100000)) t(wind_code,time,price))
      TO '{folder}/行情.parquet' (FORMAT PARQUET)""")
    rows = service.quotes(day, "601665.SH", "09:30", "09:35")["data"]["rows"]
    assert [r["time"] for r in rows] == ["09:30:01.000"] * 2
    assert not service.quotes(day, "601665.SH", "09:30:01.001", "09:35")["data"]["rows"]
    dup = service.opening_snapshot(day, "601665.SH")
    assert dup["status"] == "partial" and dup["data"]["same_time_rows"] == 2
    assert service.opening_snapshot(day, "000001.SZ")["data"]["rows"][0]["time_int"] == 93001023


def test_breadth_matches_completed_date_and_industry_only(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    duckdb.execute(f"""COPY (SELECT '600519.SH' code,'2024-01-02' AS date,'123456' sw3)
                     TO '{root}/daily.parquet' (FORMAT PARQUET)""")

    def query(day):
        return service.historical_factors(day, "600519")["data"]

    assert "market-breadth" in query("2024-01-03")["missing"]
    duckdb.execute(f"""COPY (SELECT *,12 observed,11 comparable,6 advances,4 declines,1 unchanged,
                        0.01 median_ret1,0.02 dispersion1,10 comparable20,5 positive20
                        FROM (VALUES ('2024-01-02','market'),('2024-01-02','123456'),
                        ('2024-01-02','654321'),('2024-01-03','market')) t(date,scope))
                        TO '{root}/breadth.parquet' (FORMAT PARQUET)""")
    assert "market-breadth" in query("2024-01-02")["missing"]
    r = query("2024-01-04")["records"]
    assert [v["scope"] for v in r["industry-breadth"]] == ["123456"]
    assert [v["date"] for v in r["market-breadth"]] == ["2024-01-02"]
    duckdb.execute(f"""COPY (SELECT * FROM '{root}/breadth.parquet' UNION ALL
                     SELECT * FROM '{root}/breadth.parquet' WHERE scope='123456')
                     TO '{root}/dup.parquet' (FORMAT PARQUET)""")
    (root / "dup.parquet").replace(root / "breadth.parquet")
    assert "industry-breadth" in query("2024-01-04")["missing"]


def test_reconstructed_valuation_gates_each_dependency(tmp_path):
    import duckdb
    path = tmp_path / "fundamentals.parquet"
    con = duckdb.connect()
    con.execute("""COPY (SELECT '600519.SH' AS code,period_end,disclosed,2 profit_ytd,
        6 revenue_ytd,3 operating_cash_ytd,10 parent_equity,0.2 debt_ratio,
        '2025-05-10' ttm_disclosed,-1 profit_ttm,12 revenue_ttm,0 operating_cash_ttm,
        '2025-05-07' prior_disclosed,0.5 revenue_yoy,0.25 profit_yoy FROM (VALUES
        ('2025-03-31','2025-04-30'),('2024-12-31','2025-05-06'),
        ('2025-06-30','2025-04-30')) t(period_end,disclosed)) TO ? (FORMAT PARQUET)""", [str(path)])

    def rows(day, basis="daily"):
        return service._fundamentals(con, path, dict(code="600519.SH", date=day,
                                                    total_mv=120, capital_basis=basis))

    assert not rows("2025-04-29")
    r, = rows("2025-05-06")
    assert r["period_end"] == "2025-03-31" and r["pb"] == 12
    assert all(r[k] is None for k in ("ttm_disclosed", "prior_disclosed", "revenue_yoy",
                                     "profit_ttm", "profit_yoy", "ps_ttm"))
    assert rows("2025-05-07")[0]["profit_yoy"] == 0.25
    r, = rows("2025-05-10")
    assert r["ps_ttm"] == 10 and r["profit_ttm"] == -1
    assert r["pe_ttm"] is None and r["pcf_ttm"] is None
    assert rows("2025-05-10", "estimated")[0]["pb"] is None
    con.close()


def test_announcements_strictly_precede_simulation(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    path = root / "notices.parquet"
    duckdb.execute("""COPY (SELECT * FROM (VALUES
        ('300750.SZ','2026-12-02','1225704396','回购进展','unsafe'),
        ('300750.SZ','2026-12-02','bad','invalid','unsafe'),
        ('300751.SZ','2026-12-01','1234567890','other','unsafe'),
        ('300750.SZ','2026-12-03','1234567891','later','unsafe')
    ) t(code,disclosed,announcement_id,title,extra)) TO ? (FORMAT PARQUET)""", [str(path)])
    def records(day):
        return service.historical_factors(day, '300750.SZ')['data']['records']['notices']
    assert not records("2026-12-02")
    assert records("2026-12-03") == [dict(code="300750.SZ", disclosed="2026-12-02",
                                        announcement_id="1225704396", title="回购进展")]
    assert [x['title'] for x in records("2026-12-04")] == ["later", "回购进展"]


def test_archived_notices_merge_before_cutoff(tmp_path, monkeypatch):
    import sqlite3
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    db = sqlite3.connect(root / "notice-archive.sqlite")
    db.execute("CREATE TABLE notices(code, disclosed, announcement_id, title)")
    db.executemany("INSERT INTO notices VALUES(?,?,?,?)", [
        ("300841.SZ", "2025-07-13", "1224146075", "早期归档"),
        ("300841.SZ", "2025-07-15", "1224176991", "继续停牌"),
        ("300841.SZ", "2025-06-31", "1224176992", "错误日期"),
        ("300841.SZ", "2025-07-08", "bad", "无效编号"),
        ("300842.SZ", "2025-07-13", "1224146075", "其他证券"),
    ])
    db.commit()
    db.close()
    def read(day):
        return service.historical_factors(day, "300841")["data"]["records"]["notices"]
    assert [x["title"] for x in read("2025-07-14")] == ["早期归档"]
    duckdb.execute("""COPY (SELECT * FROM (VALUES
        ('300841.SZ','2025-07-14','1224146075','停牌'),
        ('300841.SZ','2025-07-14','1224176991','较早版本')
    ) t(code,disclosed,announcement_id,title)) TO ? (FORMAT PARQUET)""", [str(root / "notices.parquet")])
    assert read("2025-07-14") == []
    assert [x["title"] for x in read("2025-07-15")] == ["停牌"]
    assert [x["title"] for x in read("2025-07-16")] == ["继续停牌", "停牌"]


def test_annual_title_files_are_offline_verified_and_time_scoped(tmp_path, monkeypatch):
    import hashlib
    import json
    import duckdb
    import pytest
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    monkeypatch.setattr(service, "_connect", lambda: pytest.fail("network fetch"))
    directory = tmp_path / "runtime/supplement/notices"
    directory.mkdir(parents=True)
    tmp = directory / "fixture"
    duckdb.execute("""COPY (SELECT * FROM (VALUES
       ('300841.XSHE', DATE '2025-07-14','停牌','https://static.cninfo.com.cn/finalpage/2025-07-14/1224146075.PDF'),
       ('300841.XSHE', DATE '2025-07-13','错期','https://static.cninfo.com.cn/finalpage/2025-07-14/1224146076.PDF'),
       ('300841.XSHE', DATE '2025-07-15','续停','https://static.cninfo.com.cn/finalpage/2025-07-15/1224176991.pdf'),
       ('300842.XSHE', DATE '2025-07-12','别股','https://static.cninfo.com.cn/finalpage/2025-07-12/1224146075.PDF')
    ) t(symbol,ann_date,title,url)) TO ? (FORMAT PARQUET)""", [str(tmp)])
    raw = tmp.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    dest = directory / (digest + ".parquet")
    tmp.rename(dest)
    part = dict(path='news-corpus/announcements/2025.parquet', bytes=len(raw), sha256=digest)
    pointer = directory / 'current.json'
    pointer.write_text(json.dumps(dict(schema='chives-supplement-v1', datasets=[dict(id='news-corpus', files=[part])])))
    def read(day):
        return service.historical_factors(day, '300841.SZ')['data']['records']['notices']
    assert not read('2025-07-14')
    assert read('2025-07-15') == [dict(code='300841.SZ', disclosed='2025-07-14', announcement_id='1224146075', title='停牌')]
    assert [r['title'] for r in read('2025-07-16')] == ['续停', '停牌']
    hits = service._annual_rows.cache_info().hits
    assert read('2025-07-14') == []
    assert service._annual_rows.cache_info().hits == hits + 1
    dest.write_bytes(raw[:-1] + b'X')
    root = tmp_path / 'runtime/research-factors'
    root.mkdir()
    duckdb.execute("COPY (SELECT '300841.SZ' AS code,'2025-07-11' AS date) TO ? (FORMAT PARQUET)",
                   [str(root / 'daily.parquet')])
    damaged = service.historical_factors('2025-07-16', '300841.SZ')['data']
    assert not damaged['records']['notices'] and 'notices' in damaged['missing']
    assert damaged['records']['daily'][0]['date'] == '2025-07-11'


def test_standard_daily_cache_before_simulation_without_private_factors(tmp_path, monkeypatch):
    import sqlite3
    monkeypatch.setattr(service, '_ROOT', tmp_path)
    path = tmp_path / 'runtime/marketdata'
    path.mkdir(parents=True)
    db = sqlite3.connect(path / 'daily.sqlite')
    db.execute('create table bars(code,date,open,high,low,close,volume,amount)')
    db.executemany('insert into bars values(?,?,?,?,?,?,?,?)', [
        ('600519.SH','2025-07-11',8,9,7,8,200,1600),
        ('600519.SH','2025-07-14',8,9,7,8,0,0),
        ('600519.SZ','2025-07-14',10,11,9,10,200,2000),
        ('600519.SH','2025-07-15',10,11,9,10,200,2000),
    ])
    db.commit()
    db.close()
    r = service.historical_factors('2025-07-15', '600519.SH')['data']
    assert r['records']['daily'][0]['date'] == '2025-07-11'
    assert r['records']['daily'][0]['daily_only'] and 'daily-factors' in r['missing']
    assert not service.historical_factors('2025-07-11', '600519.SH')['data']['records']['daily']


def test_notice_catalogue_labels_do_not_reveal_later_actions(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    duckdb.execute("""COPY (SELECT * FROM (VALUES
        ('300512.SZ','2026-10-08','1225591662','减持预披露（更新前）'),
        ('300512.SZ','2026-10-08','1225591663','回购计划（已取消）'),
        ('300512.SZ','2026-10-08','1225591664','评估报告 (更新前）'),
        ('300512.SZ','2026-10-08','1225591665','更新前两轮问询函（更新前）（英文）'),
        ('300512.SZ','2026-10-08','1225591666','（更新前）'),
        ('300512.SZ','2026-10-09','1225591667','关于已取消回购计划的公告')
    ) t(code,disclosed,announcement_id,title)) TO ? (FORMAT PARQUET)""", [str(root / "notices.parquet")])
    def read(day):
        rows = service.historical_factors(day, '300512.SZ')['data']['records']['notices']
        return [r["title"] for r in rows]
    assert read('2026-10-09') == ['更新前两轮问询函（英文）','评估报告','回购计划','减持预披露']
    assert read('2026-10-10')[0] == '关于已取消回购计划的公告'


def test_historical_opening_trade_windows_are_separate_and_optional(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    folder = root / "hf-opening-audit"
    folder.mkdir(parents=True)
    duckdb.execute("""copy (select '2024-07-31' as date,'603325.SH' as code)
                    to ? (format parquet)""", [str(root / "daily.parquet")])
    path = folder / "2024-07-31.parquet"
    def write(auction, n=1):
        values = [92500000, auction, 59600000, 596000, 596000] if auction else [
            93000000, None, None, None, None]
        duckdb.execute("""copy (select '2024-07-31' as date,'603325.SH' as code,
            ? first_ms,93459999 last_ms,2 n,150 shares,90000000 notional,590000 low,610000 high,
            ? auction_shares,? auction_notional,? auction_low,? auction_high from range(?))
            to ? (format parquet)""", [*values, n, str(path)])
    def read(date='2024-08-01'):
        return service.historical_factors(date,'603325.SH')['data']['records'].get('opening-trades', [])
    write(100)
    assert not read('2024-07-31')
    row, = read()
    assert row['auction_vwap'] == 59.6 and row['open5_vwap'] == 60
    assert row['research_only'] is True and row['eligible_for_fill'] is False
    assert row['open5_shares'] == 150 and row['open5_yuan'] == 9000
    write(0)
    assert 'auction_shares' not in read()[0]
    write(1)
    assert not read()
    write(100,2)
    assert not read()
    path.write_bytes(b'broken')
    assert not read()


def test_opening_review_diagnostics_are_optional_strict_and_post_session(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    duckdb.execute("copy (select '2025-06-16' as date,'601718.SH' as code) to ? (format parquet)",
                   [str(root / "daily.parquet")])
    path = root / "opening-review.parquet"
    def read(day="2025-06-17"):
        return service.historical_factors(day, "601718.SH")["data"]["records"].get("opening-review", [])
    def write(n=1, **changes):
        values = dict(trade_date="2025-06-16", wind_code="601718.SH", reason="amount",
                      daily_open=2.91, review_only=True, price=2.91, low=2.88, high=2.94,
                      volume_shares=1000, amount=2910., source="BaoStock-private-audit/5m-unadjusted/"+"a"*64)
        values.update(changes)
        cols = ",".join('? as "'+k+'"' for k in values)
        duckdb.execute(f"copy (select {cols} from range({n})) to ? (format parquet)",
                       [*values.values(), str(path)])
    assert not read()
    write()
    assert not read("2025-06-16")
    row, = read()
    assert row["research_only"] and not row["eligible_for_fill"]
    assert row["independent_0935"]["vwap"] == 2.91
    write(price=None, low=None, high=None, volume_shares=None, amount=None, source=None)
    assert "independent_0935" not in read()[0]
    for change in (dict(n=2), dict(trade_date="2025-06-15"), dict(wind_code="601718.SZ"),
                   dict(reason="unknown"), dict(price=2.90), dict(amount=float("nan")),
                   dict(volume_shares=0), dict(source="unverified"), dict(review_only=False),
                   dict(low=3.), dict(amount=9999.), dict(amount=None)):
        write(**change)
        assert not read(), change
    path.write_bytes(b"damaged")
    assert not read()


def test_daily_path_risk_and_newer_local_bar_take_precedence(tmp_path, monkeypatch):
    import json
    import sqlite3
    import duckdb
    import math
    from datetime import date, timedelta
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    dates = [(date(2025, 1, 1) + timedelta(days=i)).isoformat() for i in range(62)]
    calendar = tmp_path / "config/trade_calendar.json"
    calendar.parent.mkdir()
    calendar.write_text(json.dumps(dates))
    path = tmp_path / "runtime/marketdata/daily.sqlite"
    path.parent.mkdir(parents=True)
    root = tmp_path / "runtime/research-factors"
    root.mkdir()
    db = sqlite3.connect(path)
    db.execute("create table bars(code,date,open,high,low,close,volume,amount,adj_factor)")
    for i, stamp in enumerate(dates):
        value = {10: 60, 50: 80, 61: 1}.get(i, 100)
        factor = 2 if i >= 25 else 1
        db.execute("insert into bars values(?,?,?,?,?,?,?,?,?)",
                   ("600519.SH", stamp, *([value / factor] * 4), 1000, 100000, factor))
    db.commit()
    def read():
        return service.historical_factors(dates[61], "600519.SH")["data"]
    row, = read()["records"]["daily"]
    assert row["date"] == dates[60] and row["daily_only"]
    assert math.isclose(row["path_mdd20"], -.2) and math.isclose(row["path_mdd60"], -.4)
    assert math.isclose(row["downside_rms60"], math.sqrt(.2 / 60))
    assert math.isclose(row["worst3_mean60"], -.2) and row["peak_age60"] == 0
    duckdb.execute("copy (select ? as date, '600519.SH' as code, 7 as ret1) to ? (format parquet)",
                   [dates[59], str(root / "daily.parquet")])
    result = read()
    assert result["records"]["daily"] == [row] and "daily-factors" in result["missing"]
    db.execute("update bars set volume=0 where date=?", (dates[20],))
    db.commit()
    r = read()["records"]["daily"][0]
    assert "path_mdd60" not in r and r["path_mdd20"] == row["path_mdd20"]
    db.execute("update bars set adj_factor=0 where date=?", (dates[53],))
    db.commit()
    assert "path_mdd20" not in read()["records"]["daily"][0]
    db.execute("delete from bars where date=?", (dates[60],))
    db.commit()
    db.close()
    assert read()["records"]["daily"] == [dict(date=dates[59], code="600519.SH", ret1=7)]


def test_flow_windows_round_trip_and_never_bridge_a_rejected_audit(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    monkeypatch.setattr(service, "HF", str(tmp_path))
    monkeypatch.setattr(service, "_connect", duckdb.connect)
    day, symbol = "2024-01-02", "600519.SH"
    folder = tmp_path / service._qdate(day)
    folder.mkdir(parents=True)
    duckdb.execute("""COPY (SELECT * FROM (VALUES
        ('600519.SH',92500,101000,100,NULL,'T'),
        ('600519.SH',93000,100000,200,'B','T'),
        ('600519.SH',93459999,102000,100,'N','T'),
        ('600519.SH',93500,98000,300,'S','T'),
        ('600519.SH',143000,110000,10,'S','T'),
        ('600519.SH',150000000,120000,5,'','T'),
        ('600519.SH',150001000,120000,5,'B','T'))
        t(wind_code,time,price,volume,bs_flag,trade_code))
        TO ? (FORMAT PARQUET)""", [str(folder / '逐笔成交.parquet')])
    row, = service.moneyflow(symbol, day, day)['data']['rows']
    assert (row['auction_shares'], row['open5_shares'], row['last30_shares']) == (100, 300, 15)
    assert row['unclassified_trades'] == 3 and row['unclassified_yuan'] == 2090
    assert row['open_unclassified_yuan'] == 1020 and row['open5_yuan'] == 3020
    assert row['buy_amount'] + row['sell_amount'] + row['unclassified_yuan'] == row['amount']
    assert row['unclassified_before_open'] == row['unclassified_at_close'] == 1
    root = tmp_path / 'runtime/research-factors'
    (root / 'flow').mkdir(parents=True)
    path = root / 'flow' / (day + '.parquet')
    duckdb.execute("copy (select ? as date, ? as code) to ? (format parquet)",
                   [day, symbol, str(root / 'daily.parquet')])
    def write(n):
        duckdb.execute("copy (select " + ",".join('?'+' as "' + k + '"' for k in row)
                       + " from range(?)) to ? (format parquet)", [*row.values(), n, str(path)])
    def read(date='2024-01-03'):
        return service.historical_factors(date, symbol)['data']
    write(1)
    assert 'opening-trades' in read(day)['missing']
    item, = read()['records']['opening-trades']
    assert item['open5_shares'] == 300 and item['auction_shares'] == 100
    assert not any(k.startswith('last30') for k in item)
    for bad in [dict(open5_vwap=15), dict(open5_yuan=1), dict(open5_low=float('nan')),
                dict(volume=1), dict(auction_trades=0), dict(open5_shares=-1), dict(n_trades=1)]:
        assert not service._flow_opening({**row, **bad})
    assert not service._flow_opening(dict(date=day, wind_code=symbol))
    check = root / 'opening-check'
    check.mkdir()
    def reference(n=1, **changes):
        bar = dict(code=symbol, stamp=day+' 09:35:00', open=10.1, high=10.2, low=10,
                   close=10.2, volume=400, amount=4030.5)
        bar.update(changes)
        duckdb.execute("copy (select " + ",".join('? as "' + k + '"' for k in bar)
                       + " from range(?)) to ? (format parquet)", [*bar.values(), n, str(check/path.name)])
    monkeypatch.setattr(service, '_daily_totals', lambda *args: [(50000, 500000)])
    write(1)
    for bad in [dict(n=2),dict(stamp=day+' 09:40:00'),dict(code='000001.SZ'),dict(open=10),
                dict(high=10.3),dict(low=9),dict(close=11),dict(volume=401),dict(amount=4030.51),
                dict(amount=float('nan'))]:
        reference(**bad)
        assert 'opening-trades' in read()['missing']
    reference()
    assert 'opening-trades' in read(day)['missing']
    checked = read()
    assert 'flow-daily-conflict' in checked['missing'] and 'flow' not in checked['records']
    verified, = checked['records']['opening-trades']
    assert verified['check']=='combined_0935_bar' and verified['research_only'] and not verified['eligible_for_fill']
    (root / 'hf-opening-audit').mkdir()
    (root / 'hf-opening-audit' / path.name).write_bytes(b'broken')
    assert 'opening-trades' in read()['missing']
    write(2)
    assert 'flow' in read()['missing']
    path.write_bytes(b'broken')
    assert 'flow' in read()['missing'] and read()['records']['daily']


def test_session_returns_exclude_today_and_split_adjustments_and_halts(tmp_path, monkeypatch):
    import json
    import math
    import sqlite3
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    calendar = tmp_path / 'config/trade_calendar.json'
    calendar.parent.mkdir()
    calendar.write_text(json.dumps(['2025-01-03', '2025-01-06', '2025-01-07', '2025-01-08']))
    raw = tmp_path / 'runtime/marketdata/daily.sqlite'
    raw.parent.mkdir(parents=True)
    with sqlite3.connect(raw) as db:
        db.execute('create table bars(code,date,open,high,low,close,volume,amount,adj_factor)')
        db.executemany("insert into bars values('600519.SH',?,?,?,?,?,100,1000,?)", [
            ('2025-01-03', 20,20,20,20,1), ('2025-01-06', 11,12,10,12,2),
            ('2025-01-08', 16,16,16,16,2)])
    def read(day):
        return service.historical_factors(day, '600519.SH')['data']['records'].get('session-returns', [])
    first, = read('2025-01-06')
    assert first['date'] == '2025-01-03' and 'close_location' not in first and 'overnight_return' not in first
    row, = read('2025-01-07')
    assert math.isclose(row['overnight_return'], .1) and math.isclose(row['intraday_return'], 1/11)
    assert row['gap_reached'] and row['close_location'] == 1 and row['previous_session'] == '2025-01-03'
    after, = read('2025-01-09')
    assert 'overnight_return' not in after and 'gap_reached' not in after and after['intraday_return'] == 0
    root = tmp_path/'runtime/research-factors'
    root.mkdir()
    duckdb.execute("copy (select '2025-01-06' as date, '600519.SH' code, 0.2 ret1) to ? (format parquet)",
                   [str(root/'daily.parquet')])
    path = root/'session-returns.parquet'
    def write(previous='2025-01-03', n=1, gap=.1):
        duckdb.execute("""copy (select '2025-01-06' as date,'600519.SH' code,1/11 intraday_return,
                       2/11 range_over_open,1 close_location,? previous_session,? overnight_return,
                       true gap_reached from range(?)) to ? (format parquet)""",[previous,gap,n,str(path)])
    write()
    assert read('2025-01-07')[0]['gap_reached']
    write('2025-01-07')
    assert not read('2025-01-07')
    write(n=2)
    assert not read('2025-01-07')
    write(gap=.2)
    assert not read('2025-01-07')
    path.write_bytes(b'broken')
    assert not read('2025-01-07')
    assert read('2025-01-09') == [after]


def test_disclosure_events_before_truncation(tmp_path, monkeypatch):
    import sqlite3
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    db = sqlite3.connect(root / "notice-archive.sqlite")
    db.execute("CREATE TABLE notices(code, disclosed, announcement_id, title)")
    titles = ["2023年年度报告", "平安银行：2023年年度报告", "2023年年度报告摘要",
              "2022年年度报告（修订版）", "2024年第一季度报告", "关于限售股上市流通的核查意见",
              "关于限售股上市流通的提示性公告", "关于限售股延期上市流通的公告"]
    db.executemany("INSERT INTO notices VALUES('000001.SZ',?,?,?)", [
        ("2024-03-15" if i < len(titles) else "2024-03-16", str(1200000+i), t)
        for i, t in enumerate(titles + ["例行公告"] * 21)])
    db.commit()
    db.close()
    def read(day):
        return service.historical_factors(day, "000001.SZ")["data"]["records"]
    assert not read("2024-03-15")["disclosure-events"]
    data = read("2024-03-17")
    assert len(data["notices"]) == 20 and all(x["title"] == "例行公告" for x in data["notices"])
    unlock, report = data["disclosure-events"]
    assert unlock["kind"] == "unlock_notice" and unlock["announcement_id"] == "1200006"
    assert report["report_period"] == "2023Q4" and report["announcement_id"] == "1200000"


def test_issuer_title_and_short_quarter():
    rows = [dict(code="600519.SH", disclosed="2025-10-30", title=t, announcement_id=str(1234567+i))
            for i, t in enumerate(["贵州茅台2025年三季度报告", "关于更正2024年年度报告"])]
    assert service._disclosure_events(rows) == [dict(rows[0], kind="report", report_period="2025Q3")]


def test_subsidiary_does_not_advance_parent_report():
    rows = [dict(code="601318.SH", disclosed=day, title=t, announcement_id=str(1234567+i))
            for i, (day, t) in enumerate([
                ("2025-04-19", "中国平安：平安银行股份有限公司2025年第一季度报告"),
                ("2025-04-22", "中国平安H股公告-2025年第一季度报告"),
                ("2025-04-26", "中国平安2025年第一季度报告")])]
    assert service._disclosure_events(rows[:2]) == []
    assert service._disclosure_events(rows) == [dict(rows[2], kind="report", report_period="2025Q1")]


def test_report_full_name_requires_unique_prior_board_dates():
    issuer = "北京金隅集团股份有限公司"
    other = "唐山冀东水泥股份有限公司"
    def filing(day, name, number, suffix="第七届董事会第九次会议决议公告", code="601992.SH"):
        return dict(code=code, disclosed=day, announcement_id=str(number), title=name+suffix)
    first = filing("2024-05-01", issuer, 1210001)
    second = filing("2025-01-08", issuer, 1210002)
    parent = filing("2025-04-30", issuer, 1210003, "2025年第一季度报告")
    child = filing("2025-04-29", other, 1210004, "2025年第一季度报告")
    expected = dict(parent, kind="report", report_period="2025Q1", issuer_evidence=["1210001", "1210002"])
    assert service._disclosure_events([first, second, child, parent]) == [expected]
    for invalid in (dict(first, disclosed="2024-04-28"), dict(first, disclosed=second["disclosed"]),
                    dict(first, code="600613.SH"), dict(first, disclosed=parent["disclosed"])):
        assert not service._disclosure_events([invalid, second, parent])
    competing = [filing("2025-02-01", other, 1210005), filing("2025-03-01", other, 1210006)]
    assert not service._disclosure_events([first, second, *competing, child, parent])
    assert not service._disclosure_events([second, parent, dict(first, disclosed="2025-05-01")])


def test_benchmarks_need_consecutive_closes_and_same_session(tmp_path, monkeypatch):
    import json
    import duckdb
    from datetime import date, timedelta
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    config = tmp_path / "config"
    config.mkdir()
    days = [(date(2024, 1, 1) + timedelta(days=i)).isoformat() for i in range(62)]
    (config / "trade_calendar.json").write_text(json.dumps(days))
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    monkeypatch.setenv("CN_DAILY_STORE_DB", str(tmp_path / "marketdata/daily.sqlite"))
    path = root / "benchmark-closes.parquet"
    with duckdb.connect() as con:
        con.execute("create table bars(symbol varchar,date varchar,close double)")
        con.executemany("insert into bars values (?,?,?)",
                        [(symbol, day, 100+i) for symbol in ("H00985", "sh000905", "invalid")
                         for i, day in enumerate(days)])
        con.execute("delete from bars where symbol='sh000905' and date=?", [days[55]])
        con.execute("insert into bars values ('sh000905',?,1)", [days[61]])
        con.execute("copy bars to ? (format parquet)", [str(path)])
        a, b = service._benchmark_returns(con, root, days[60])
        assert a["symbol"] == "H00985" and a["close"] == 160 and a["ret60"] == 160/100-1
        assert a["ret20"] == 160/140-1 and a["ret5"] == 160/155-1
        assert b["ret1"] == 160/159-1 and "ret5" not in b and "ret60" not in b
        assert [r["symbol"] for r in service._benchmark_returns(con, root, days[61])] == ["H00985"]
        path.write_bytes(b"broken")
        assert not service._benchmark_returns(con, root, days[60])


def test_optional_damage_does_not_erase_independent_history(tmp_path, monkeypatch):
    import sqlite3
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    path = root.parent / "marketdata"
    path.mkdir()
    db = sqlite3.connect(path / "daily.sqlite")
    db.execute("create table bars(code,date,open,high,low,close,volume,amount)")
    db.execute("insert into bars values('600519.SH','2025-07-11',8,9,7,8,200,1600)")
    db.commit()
    db.close()
    with duckdb.connect() as con:
        con.execute("copy (select '600519.SH' code, '2025-07-10' disclosed, "
                    "'1234567' announcement_id, '公告' title) to ? (format parquet)", [str(root / "notices.parquet")])
    for key in ("daily", "opening-profile", "survey", "fundamentals", "breadth", "pledge",
                "earnings-events", "ownership", "holders-count"):
        (root / (key + ".parquet")).write_bytes(b"broken")
    def check():
        result = service.historical_factors("2025-07-15", "600519.SH")["data"]
        assert result["records"]["daily"][0]["daily_only"]
        assert result["records"]["notices"][0]["announcement_id"] == "1234567"
        assert {"daily-factors", "survey", "opening-profile", "fundamentals",
                "market-breadth", "industry-breadth"} <= set(result["missing"])
    check()
    for day, count in (("2025-07-12", 2), ("2025-07-1!", 1)):
        with duckdb.connect() as con:
            con.execute("copy (select '600519.SH' code, ? as date from range(?)) to ? (format parquet)",
                        [day, count, str(root / "daily.parquet")])
        check()


def test_daily_flow_conflict_isolated_in_both_tools(tmp_path, monkeypatch):
    import duckdb
    import sqlite3
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors/flow"
    root.mkdir(parents=True)
    market = tmp_path / "runtime/marketdata"
    market.mkdir()
    symbol = "600000.SH"
    day = "2024-01-02"
    db = sqlite3.connect(market / "daily.sqlite")
    db.execute("create table bars(code,date,open,high,low,close,volume,amount)")
    db.executemany("insert into bars values(?,?,10,10,10,10,?,?)",
                   [(symbol, day, 100000, 1000000), (symbol, "2024-01-03", 1, 10)])
    db.commit()
    db.close()
    for vol, amt, conflict in [(99900, 999000, False), (99899, 1000000, True),
                               (100000, 998999, True), (100000, float("nan"), True)]:
        duckdb.execute("copy (select ? as date,? as wind_code,12 n_trades,? as volume,? as amount) "
                       "to ? (format parquet)", [day, symbol, vol, amt, str(root / (day + ".parquet"))])
        data = service.historical_factors("2024-01-03", symbol)["data"]
        assert data["records"]["daily"][0]["date"] == day
        assert ("flow-daily-conflict" in data["missing"]) == conflict
        assert ("flow" in data["records"]) != conflict
        answer = service.moneyflow(symbol, day, day)
        if conflict:
            assert answer["data"]["skipped"] == [{"date": day, "error": "daily_totals_conflict"}]
            assert answer["status"] == "error"
        else:
            assert answer["data"]["rows"][0]["volume"] == vol


def test_ended_flow_reference_respects_listing_period(tmp_path, monkeypatch):
    import sqlite3
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    market = tmp_path / "runtime/marketdata"
    market.mkdir(parents=True)
    db = sqlite3.connect(market / "daily.sqlite")
    db.executescript("""
        create table bars(code,date,volume,amount);
        create table ended_history_bar(archive_sha256,date,volume,amount);
        create table ended_history_archive(sha256,code,listed_on,removed_on);
        insert into ended_history_archive values('x','301139.SZ','2026-10-12','2026-10-13');
        insert into ended_history_bar values('x','2026-10-12',12260700,10341800);
        insert into ended_history_bar values('x','2026-10-13',12260700,10341800);
    """)
    db.close()
    row = dict(volume=12170287, amount=10262393.95)
    assert service._flow_conflict(row, '2026-10-12', '301139.SZ')
    assert not service._flow_conflict(row, '2026-10-13', '301139.SZ')
    assert not service._flow_conflict(row, '2026-10-12', '301139.SH')


def test_coarse_amount_needs_independent_exact_totals(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    folder = tmp_path / "runtime/research-factors"
    folder.mkdir(parents=True)
    p = folder / "bao-totals.parquet"
    day, code = "2026-12-25", "000838.SZ"
    def check(vol=458800, amount=146816, daily=150000):
        row = dict(volume=vol, amount=amount, totals_check="untrusted")
        ref = dict(code=code, date=day, volume=458800, amount=daily)
        blocked = service._flow_conflict(row, day, code, [ref])
        assert row.get("totals_check") == (None if blocked else "baostock_exact_daily_rounded")
        return blocked
    def write(d=day, c=code, n=1):
        duckdb.execute("copy (select ? as date,? as code,458800 volume,14681600 amount_fen "
                       "from range(?)) to ? (format parquet)", [d,c,n,str(p)])
    assert check()
    p.write_bytes(b"bad")
    assert check()
    write(d="2026-12-26")
    assert check()
    write(c="000838.SH")
    assert check()
    write(n=2)
    assert check()
    write()
    assert not check() and not check(amount=146815.9999999)
    assert check(vol=458801) and check(amount=146816.01) and check(amount=146816.005)
    assert check(daily=149900) and check(daily=160000)


def test_market_seconds_dates_markets_lunch_and_invalid_proofs(tmp_path, monkeypatch):
    import duckdb
    import json
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    (root / "flow").mkdir(parents=True)
    day, symbol = "2024-01-02", "600000.SH"
    path = root / "flow" / (day + ".parquet")
    duckdb.execute("copy (select ? as date, ? as code) to ? (format parquet)",
                   [day, symbol, str(root / "daily.parquet")])
    bits = list("1" * 14220)
    for i in (0, 299, 300, 7199, 7200, 14219):
        bits[i] = "0"
    mask = format(int("".join(bits), 2), "03555x")
    def write(date=day, market="SH", n=16000, present=14214, value=mask):
        proof = json.dumps(dict(version=1, day=date, kind="positive_prints",
                                markets={market:dict(prints=n, present=present, hex=value)}))
        duckdb.execute(f"""copy (select '{day}' as date,'{symbol}' wind_code,16000 n_trades,100 volume,
                         1300 amount) to '{path}' (format parquet,kv_metadata {{chives_seconds:'{proof}'}})""")
    def history(d="2024-01-03"):
        return service.historical_factors(d, symbol)["data"]["records"]
    write()
    assert "market-seconds" not in history(day)
    item, = history()["market-seconds"]
    assert item["no_print_seconds"] == 6 and item["intervals"] == 5
    assert item["open5_no_print"] == 2 and item["last_continuous_27m_no_print"] == 1
    assert item["longest"][0] == {"first":"09:34:59","last":"09:35:00","seconds":2}
    assert [r["first"] for r in item["longest"][2:]] == ["11:29:59","13:00:00","14:56:59"]
    assert service.moneyflow(symbol,day,day)["data"]["market_seconds"] == [item]
    for bad in [dict(date="2024-01-03"), dict(market="SZ"), dict(n=16001),
                dict(present=0), dict(value="0"*3554), dict(value="Z"*3555)]:
        write(**bad)
        result = history()
        assert "market-seconds" not in result and result["flow"]


def test_separate_regular_and_after_hours_requires_proof(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors/post-close"
    root.mkdir(parents=True)
    day, code = "2026-10-28", "600340.SH"
    path = root / (day + ".parquet")
    values = dict(n_trades=105, volume=10500, amount=105000, buy_amount=60000,
                  sell_amount=40000, unclassified_trades=5, unclassified_yuan=5000)
    for side in ("buy","sell"):
        for size in ("small","mid","large","xlarge"):
            values[size+"_"+side] = values[side+"_amount"] if size == "small" else 0
    raw = dict(date=day,wind_code=code,**values,unclassified_at_close=4,unclassified_before_open=1)
    proof = dict(date=day,wind_code=code,n_trades=105,volume=10500,amount=105000,
                 post_start=150500000,post_end=153000000,post_low=100000,post_high=100000,
                 post_other=0, **{"post_"+k:0 for k in values})
    proof.update(post_volume=500,post_amount=5000,post_n_trades=5,post_buy_amount=3000,
                 post_small_buy=3000,post_unclassified_trades=2,post_unclassified_yuan=2000)
    ref = dict(date=day,code=code,volume=10000,amount=100000,close=10)
    def write(n=1,**changes):
        data={**proof,**changes}
        duckdb.execute("copy (select "+",".join('? as "' + k + '"' for k in data)+
                       " from range(?)) to ? (format parquet)",[*data.values(),n,str(path)])
    def reject():
        row = raw.copy()
        assert service._flow_conflict(row,day,code,[ref]) and row == raw
    reject()
    path.write_bytes(b'broken')
    reject()
    for bad in [dict(n=2),dict(post_other=1),dict(date='2026-10-29'),dict(wind_code='600340.SZ'),
                dict(post_start=150459999),dict(post_end=153001000),dict(post_start=150560000),
                dict(post_high=110000),dict(post_low=float('nan')),dict(post_small_buy=1),
                dict(post_volume=501),dict(post_volume=-1),dict(post_unclassified_trades=5),
                dict(post_amount=5001),dict(amount=106000),dict(post_n_trades=105)]:
        write(**bad)
        reject()
    write()
    row=raw.copy()
    assert not service._flow_conflict(row,day,code,[ref])
    assert row['totals_check']=='regular_session_verified'
    assert (row['volume'],row['amount'],row['n_trades'])==(10000,100000,100)
    assert row['small_buy']==row['buy_amount']==57000 and row['after_hours']['small_buy']==3000
    assert row['unclassified_at_close']==2 and row['unclassified_trades']==3
    assert row['unclassified_yuan']==3000 and row['after_hours']['unclassified_yuan']==2000
    assert service._flow_conflict(raw.copy(),day,code,[{**ref,'amount':100101}])
    assert service._flow_conflict(raw.copy(),day,code,[{**ref,'volume':10101}])

    raw.update(last30_shares=500,last30_yuan=5000,last30_trades=5,last30_low=10,last30_high=10,last30_vwap=10)
    boundary=dict(post_other=2,other_first=150001200,other_last=150001200,other_volume=200,
                  other_amount=2000,other_low=100000,other_high=100000,tail_count=6,tail_close=10,
                  ref_volume=10000,ref_amount=100000,tail_volume=700,tail_amount=7003)
    for bad in [dict(other_last=150001201),dict(other_first=150002000,other_last=150002000),
                dict(other_low=99999),dict(tail_count=5),dict(tail_close=9),dict(tail_volume=701),
                dict(tail_amount=7003.01),dict(ref_amount=100000.01),dict(ref_volume=9999),
                dict(other_amount=1999),dict(post_other=201)]:
        write(**{**boundary,**bad})
        reject()
    write(**boundary)
    row=raw.copy()
    assert not service._flow_conflict(row,day,code,[ref])
    assert row['close_boundary']['time_ms']==150001200 and row['volume']==10000
    assert (row['last30_shares'],row['last30_yuan'],row['last30_trades'],row['last30_vwap'])==(700,7000,7,10)


def test_missing_flow_with_active_bar_is_not_no_trades(tmp_path, monkeypatch):
    import duckdb
    import sqlite3
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors/flow"
    root.mkdir(parents=True)
    market = tmp_path / "runtime/marketdata"
    market.mkdir()
    day, next_day = "2024-01-02", "2024-01-03"
    with sqlite3.connect(market / "daily.sqlite") as db:
        db.execute("create table bars(code,date,open,high,low,close,volume,amount)")
        db.executemany("insert into bars values('000001.SZ',?,10,10,10,10,?,?)",
                       [(day, 1000, 10000), (next_day, 0, 0)])
    for stamp in (day, next_day):
        duckdb.execute("copy (select ? as date,'600000.SH' wind_code,1 n_trades) to ? (format parquet)",
                       [stamp, str(root / (stamp + ".parquet"))])
    for symbol in ("000001.SZ", "000001.sz", "000001"):
        result = service.moneyflow(symbol, day, next_day)
        assert result["status"] == "error"
        assert result["data"]["skipped"] == [{"date": day, "error": "missing_trade_evidence"}]
        assert result["data"]["no_trade_records"] == [next_day]
    assert service.moneyflow("000001.SH", day, day)["status"] == "empty"
    assert service.moneyflow("000001.SZ", next_day, next_day)["status"] == "empty"
    data = service.historical_factors(next_day, "000001.SZ")["data"]
    assert "flow-missing-trades" in data["missing"] and "flow" not in data["records"]
    assert "flow-missing-trades" not in service.historical_factors(day, "000001.SZ")["data"]["missing"]
    duckdb.execute("copy (select ? as date,'000001.SZ' wind_code,0 n_trades,1000 volume,10000 amount) "
                   "to ? (format parquet)", [day, str(root / (day + ".parquet"))])
    data = service.historical_factors(next_day, "000001.SZ")["data"]
    assert "flow-missing-trades" in data["missing"] and "flow" not in data["records"]


def test_missing_flow_uses_delisted_bar_only_before_removal(tmp_path, monkeypatch):
    import duckdb
    import sqlite3
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors/flow"
    root.mkdir(parents=True)
    market = tmp_path / "runtime/marketdata"
    market.mkdir()
    with sqlite3.connect(market / "daily.sqlite") as db:
        db.executescript("""
            create table bars(code,date,volume,amount);
            create table ended_history_archive(code,sha256,listed_on,removed_on);
            create table ended_history_bar(archive_sha256,date,volume,amount);
            insert into ended_history_archive values('000001.SZ','a','2024-01-02','2024-01-03');
            insert into ended_history_bar values('a','2024-01-02',900,9000),('a','2024-01-03',900,9000);
        """)
    for stamp in ("2024-01-02", "2024-01-03"):
        duckdb.execute("copy (select ? as date, '000001.SZ' wind_code,0 n_trades) to ? (format parquet)",
                       [stamp, str(root / (stamp + ".parquet"))])
    data = service.moneyflow("000001.SZ", "2024-01-02", "2024-01-03")["data"]
    assert data["no_trade_records"] == ["2024-01-03"]
    assert data["skipped"] == [{"date": "2024-01-02", "error": "missing_trade_evidence"}]


def test_survey_observation_cutoff_and_invalid_dates(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    with duckdb.connect() as con:
        con.execute('create table events(SECUCODE varchar, NOTICE_DATE varchar, RECEIVE_START_DATE varchar, '
                    'RECEIVE_END_DATE varchar, RECEIVE_WAY_EXPLAIN varchar, "SUM" bigint, EITIME varchar)')
        rows = [
            ("2025-01-02","2025-01-01",None,"late","2025-01-06 07:30:00"),
            ("2025-01-02","2025-01-01","2025-01-07","span","2025-01-02"),
            ("2025-01-03","2025-01-01",None,"early","2025-01-01"),
            ("2025-01-01","2025-01-02","2025-01-01","inverted","2025-01-01"),
            ("2025-01-02","2025-01-01","broken","bad","2025-01-01"),
            ("2025-01-02","2025-01-01",None,"absent",None),
            ("2025-01-02","2025-01-01",None,"infinite","-infinity"),
            ("2025-02-30","2025-01-01",None,"invalid","2025-01-01"),
        ]
        con.executemany("insert into events values ('600519.SH',?,?,?,?,2,?)", rows)
        con.execute("copy events to ? (format parquet)", [str(root/'survey.parquet')])
    def visible(day):
        data = service.historical_factors("2025-01-"+day, "600519.SH")["data"]
        return {r["RECEIVE_WAY_EXPLAIN"]: r["available_after"] for r in data["records"]["survey"]}
    assert visible("03") == {}
    assert visible("06") == {"early":"2025-01-03"}
    assert visible("07") == {"early":"2025-01-03", "late":"2025-01-06"}
    assert visible("08") == {"early":"2025-01-03", "late":"2025-01-06", "span":"2025-01-07"}


def test_pressure_completed_session_and_corrupt_rows(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    day, code = '2024-01-03', '600519.SH'
    path = root/'opening-pressure.parquet'
    duckdb.execute("copy (select ? as date, ? as code) to ? (format parquet)",
                   [day, code, str(root/'daily.parquet')])
    def write(n=1, **changes):
        row = dict(date=day, wind_code=code, observed_time=93459999,
                   depth5_shares=300, spread_bps=7.5, imbalance5=-.25)
        row.update(changes)
        duckdb.execute("copy (select "+",".join('? as "' + k + '"' for k in row)
                       +" from range(?)) to ? (format parquet)", [*row.values(), n, str(path)])
    def query(d='2024-01-04'):
        return service.historical_factors(d, '600519')['data']
    write()
    assert 'opening-pressure' in query(day)['missing']
    item, = query()['records']['opening-pressure']
    assert item['date']==day and item['time']=='09:34:59.999' and item['wind_code']==code
    assert item['research_only'] and not item['eligible_for_fill']
    for bad in [dict(n=2),dict(observed_time=93060000),dict(observed_time=93500000),
                dict(observed_time=92959999),dict(wind_code='600519.SZ'),dict(date='2024-01-02'),
                dict(spread_bps=float('nan')),dict(depth5_shares=0),dict(imbalance5=1.1)]:
        write(**bad)
        assert 'opening-pressure' in query()['missing']
    path.write_bytes(b'broken')
    assert query()['records']['daily'][0]['date']==day
    assert service.opening_pressure(day,code,'09:35:05')['status']=='empty'


def test_dividend_history_only_after_completed_ex_date(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    path = root / "dividend-history.parquet"
    conn = duckdb.connect()
    conn.execute("""CREATE TABLE dividends AS SELECT '688496.SH' AS code,
        '2022-12-31' AS report_period, '2023-06-06' AS declared, '2023-06-09' AS record_date,
        '2023-06-12' AS ex_date, '2023-06-12' AS payment_date, .066::DOUBLE AS cash_per_share,
        0::DOUBLE AS stock_per_share, '1216992436' AS announcement_id, repeat('a',64) AS revision""")
    def export():
        conn.execute("COPY dividends TO ? (FORMAT PARQUET)", [str(path)])
    def query(day):
        return service.historical_factors(day, "688496.SH")["data"]["records"].get("dividend-history", [])
    export()
    assert not query("2023-06-12")
    row, = query("2023-06-13")
    assert row["cash_per_share"] == .066 and row["research_only"] is True and row["eligible_for_fill"] is False
    conn.execute("INSERT INTO dividends SELECT * REPLACE (.07::DOUBLE AS cash_per_share) FROM dividends")
    export()
    assert not query("2023-06-13")
    conn.close()


def test_daily_latest_date_skips_future_rows_and_rejects_duplicates(tmp_path, monkeypatch):
    import duckdb
    monkeypatch.setattr(service, "_ROOT", tmp_path)
    root = tmp_path / "runtime/research-factors"
    root.mkdir(parents=True)
    path = root / "daily.parquet"
    conn = duckdb.connect()
    conn.execute("""CREATE TABLE d AS SELECT * FROM (VALUES
        ('600519.SH','2024-01-02','a'),('600519.SH','2024-01-03','b'),
        ('600519.SH','2024-01-05','c'),('000001.SZ','2024-01-04','x')) t(code,date,mark)""")
    def export():
        conn.execute("COPY d TO ? (FORMAT PARQUET)", [str(path)])
    def query(day):
        return service.historical_factors(day, "600519.SH")["data"]
    export()
    assert query("2024-01-02")["records"]["daily"] == []
    row, = query("2024-01-04")["records"]["daily"]
    assert row["date"] == "2024-01-03" and row["mark"] == "b"
    row, = query("2024-01-06")["records"]["daily"]
    assert row["date"] == "2024-01-05" and row["mark"] == "c"
    # 同一最新日期有重复行时仍须整体拒绝，不能任选其中一行。
    conn.execute("INSERT INTO d VALUES ('600519.SH','2024-01-05','dup')")
    export()
    data = query("2024-01-06")
    assert data["records"]["daily"] == [] and "daily" in data["missing"]
    conn.close()
