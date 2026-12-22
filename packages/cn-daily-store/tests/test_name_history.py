import io
import json
from datetime import datetime, timedelta

import pytest
from openpyxl import Workbook

from cn_daily_store.db import connect
from cn_daily_store.http import HttpClient
from cn_daily_store.name_history import FIELDS, capture_name_changes, research_names_on
from conftest import add_security, make_db


def test_exchange_changes_require_verified_boundaries_and_observation_time(tmp_path):
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(FIELDS)
    rows = [
        ("2020-08-24", "002731", "新简称", "ST旧称", "新简称"),
        ("2020-08-21", "002731", "新简称", "旧简称", "ST旧称"),
        ("2020-08-21", "200001", "测试B", "原B股", "测试B"),
    ]
    for row in rows:
        sheet.append(row)
    output = io.BytesIO()
    workbook.save(output)
    count = 3

    def provider(url, headers, timeout):
        if "xlsx" in url:
            return output.getvalue()
        return json.dumps([dict(metadata=dict(tabkey="tab2", pageno=1, recordcount=count),
                                data=[dict(zip(("bgrq", "zqdm", "zqjc", "bgqzqjc", "bghzqjc"), row)) for row in rows])]).encode()

    client = HttpClient(transport=provider, min_interval=0)
    with connect(make_db(tmp_path)) as conn:
        add_security(conn, "002731.SZ", "sz_main", "2019-01-01", "新简称")
        conn.execute("INSERT INTO security_name_observations VALUES(?,?,?,?,?)",
                     ("2020-08-25", "2020-08-25T18:00:00+08:00", "002731.SZ", "新简称", "szse"))
        conn.commit()
        receipt = capture_name_changes(conn, tmp_path / "raw", client)
        assert (receipt["rows"], receipt["aShareRows"]) == (3, 2)
        observed = datetime.fromisoformat(receipt["observedAt"])
        assert research_names_on(conn, "2020-08-21", as_of=observed - timedelta(microseconds=1)) == ({}, None)
        for day, name in (("2020-08-20", "旧简称"), ("2020-08-21", "ST旧称"), ("2020-08-23", "ST旧称"),
                          ("2020-08-24", "新简称"), ("2020-08-25", "新简称")):
            assert research_names_on(conn, day, as_of=observed) == ({"002731.SZ": name}, receipt["sha256"])
        assert research_names_on(conn, "2020-08-26", as_of=observed)[0] == {}
        count = 4
        with pytest.raises(ValueError, match="首页和下载全表不一致"):
            capture_name_changes(conn, tmp_path / "raw", client)
        assert conn.execute("SELECT COUNT(*) FROM name_change_archive").fetchone()[0] == 1
