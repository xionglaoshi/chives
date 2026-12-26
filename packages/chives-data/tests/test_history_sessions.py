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
