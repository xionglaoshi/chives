import hashlib
import json

import duckdb

from chives_data.history_sessions import TABLES, selected_tables


def test_checked_sessions_do_not_mix_no_hit_and_missing_or_read_the_future(tmp_path):
    folder = tmp_path / "sessions"
    folder.mkdir()
    rows = []
    for key in TABLES:
        path = folder / "new.parquet"
        if key == "lhb-detail":
            duckdb.execute(f"""copy (select * from (values
            ('2024-02-05','600519','A',1,2,1,3),
            ('2024-02-05','600519','B',1,2,1,3),
            ('2024-02-06','600519','C',2,4,2,6))
            t(date,code,reason,net_buy,buy,sell,turnover)) to '{path}' (format parquet)""")
        else:
            path.write_bytes(key.encode())
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        rows.append({"id":key,"from":"2024-02-05","to":"2024-02-06",
                     "files":[{"bytes":path.stat().st_size,"sha256":digest}]})
        path.replace(folder / (digest+".parquet"))
    (folder / "current.json").write_text(json.dumps({"schema":"chives-supplement-v1","datasets":rows}))
    result, absent = selected_tables("2024-02-05","600519.SH")
    assert [v["reason"] for v in result["lhb-detail"]["matches"]] == ["A","B"]
    assert set(absent) == set(TABLES) - {"lhb-detail"}
    assert selected_tables("2024-02-05","000001.SZ")[0]["lhb-detail"]["matches"] == []
    assert selected_tables("2024-02-07","600519.SH")[0] == {}
    meta = next(x for x in rows if x["id"]=="lhb-detail")["files"][0]
    (folder/(meta["sha256"]+".parquet")).write_bytes(b'x'*meta["bytes"])
    assert selected_tables("2024-02-05","600519.SH")[0] == {}


def test_reference_margin_is_market_and_session_specific(tmp_path, monkeypatch):
    from chives_data import history_sessions as h
    monkeypatch.setattr(h, "ROOT", tmp_path / "sessions")
    folder = tmp_path / 'reference-days'
    folder.mkdir()
    path = folder / 'data'
    duckdb.execute("""copy (select * from (values
      ('2026-12-24','szse','000001',100,50,NULL,10,2,NULL,20,120),
      ('2026-12-24','sse','000001',999,999,100,1,9,11,NULL,NULL),
      ('2026-12-24','sse','600519',100,50,30,1,9,11,NULL,NULL),
      ('2026-12-25','sse','600519',200,80,40,4,12,11,NULL,NULL))
      t(date,market,code,financing_balance,financing_buy,financing_repay,short_quantity,short_sell,
      short_repay,short_balance,margin_balance)) to ? (format parquet)""",[str(path)])
    body = path.read_bytes()
    digest = hashlib.sha256(body).hexdigest()
    p = path.rename(folder / (digest + '.parquet'))
    datasets = [dict(id=k, to='2026-12-24', files=[], **{'from':'2026-12-01'}) for k in h.REFERENCE_FIELDS]
    next(x for x in datasets if x['id']=='margin-detail')['files'] = [
        dict(path='margin/margin-detail.parquet', bytes=len(body), sha256=digest)]
    (folder / 'current.json').write_text(json.dumps(dict(schema='chives-supplement-v1', datasets=datasets)))
    def get(day, code):
        return h.selected_references(day,code)[0].get('margin-detail')
    assert get('2026-12-24','000001.SZ')['financing_net_buy'] is None
    assert get('2026-12-24','600519.SH')['financing_net_buy']==20
    assert not get('2026-12-25','600519.SH')
    assert not get('2026-12-23','600519.SH')
    p.write_bytes(body[:-1]+b'X')
    assert not get('2026-12-24','600519.SH')


def test_block_daily_units_and_legacy_cache(tmp_path):
    folder = tmp_path / "sessions"
    folder.mkdir()
    for extra in ["", ", 10.11 volume, 123.456789::double amount, 3 trades, 'eastmoney-detail-vwap' as source"]:
        path = folder / "sample.parquet"
        duckdb.execute(f"""copy (select '2026-10-12' trade_date,'002717.SZ' symbol,
                        12.2::double price,-0.05::double premium_ratio{extra}) to '{path}' (format parquet)""")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        files = [{"bytes":path.stat().st_size, "sha256":digest}]
        path.replace(folder / (digest + ".parquet"))
        rows = [{"id":key, "from":"2026-10-12", "to":"2026-10-12", "files":files} for key in TABLES]
        (folder / "current.json").write_text(json.dumps({"schema":"chives-supplement-v1","datasets":rows}))
        record, = selected_tables("2026-10-12", "002717.SZ")[0]["block-trades"]["matches"]
        assert float(record["premium_ratio"]) == -0.05
        assert ("derived_vwap" in record) == bool(extra)
        if extra:
            assert record["derived_vwap"] and record["volume_shares"] == 101100
            assert record["trade_count"] == 3 and float(record["amount_yuan"]) == 1234567.89


def test_industry_waits_for_both_dates_and_hides_the_next_change(tmp_path):
    from chives_data.history_sessions import selected_industry
    root = tmp_path / "sessions"
    root.mkdir()
    path = root / "input.parquet"
    duckdb.execute("""COPY (SELECT * FROM (VALUES
        ('000001','440101','1991-04-03','2015-10-27','2015-10-27'),
        ('000001','480101','2014-02-21','2024-09-27','2024-09-27'),
        ('000001','480301','2025-12-15','2025-12-12','2025-12-15'))
        t(symbol,industry_code,start_date,update_time,known)) TO ? (FORMAT PARQUET)""",[str(path)])
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    meta = dict(path='reference/sw-history.parquet',sha256=digest,bytes=path.stat().st_size)
    path = path.replace(root / (digest + ".parquet"))
    (root / 'current.json').write_text(json.dumps({'schema':'chives-supplement-v1','industry':{
        'id':'sw-history','files':[meta],'dateColumn':'known','from':'2023-12-25','to':'2026-12-25'}}))
    for day, expected in [('2024-09-26','440101'),('2024-09-27','480101'),
                          ('2025-12-12','480101'),('2025-12-15','480301')]:
        value = selected_industry(day,'000001.SZ')
        assert value['sw3'] == expected and value['known'] <= day
        assert all(v <= day for k,v in value.items() if k.endswith('date'))
        assert set(value) == {'code','date','sw3','known','start_date','update_date'}
    assert selected_industry('2026-12-26','000001.SZ') is None
    assert selected_industry('2024-09-26','000001.SH') is None
    path.write_bytes(b'x'*meta['bytes'])
    assert selected_industry('2024-09-26','000001.SZ') is None
