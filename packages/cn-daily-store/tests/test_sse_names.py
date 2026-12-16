import json
from datetime import date, datetime, timedelta

import pytest

from cn_daily_store.db import connect
from cn_daily_store.http import HttpClient
from cn_daily_store.name_history import research_names_on
from cn_daily_store.sse_names import capture_sse_names, sse_names_on
from conftest import make_db


def test_shanghai_disclosed_names_are_scoped_to_the_day_and_the_acquisition(tmp_path):
    session = date(2020, 8, 21)
    encoded = session.strftime("%Y%m%d")
    wrong_day = False

    def provider(url, headers, timeout):
        if "queryKCB" in url:
            rows = [dict(secCode="688001", secAbbr="科创证券", secType="A", tradeDate=encoded)]
        else:
            rows = [dict(secCode="600001", secAbbr=name, secType="A", tradeDate=encoded)
                    for name in ("甲", "乙")]
        rows[0]["tradeDate"] = "20200820" if wrong_day else encoded
        return json.dumps(dict(tradeDate=encoded, flag="1", isPagination="false", pageHelp={"data": rows})).encode()

    client = HttpClient(transport=provider, min_interval=0)
    with connect(make_db(tmp_path)) as conn:
        report = capture_sse_names(conn, tmp_path / "raw", client, session)
        assert report["identified"] == 1 and report["conflicts"] == ["600001.SH"]
        observed = datetime.fromisoformat(conn.execute("SELECT observed_at FROM sse_disclosed_name_archive").fetchone()[0])
        assert sse_names_on(conn, "2020-08-20", as_of=observed) == ({}, None)
        assert research_names_on(conn, "2020-08-21", as_of=observed - timedelta(microseconds=1)) == ({}, None)
        assert research_names_on(conn, "2020-08-21", as_of=observed) == ({"688001.SH": "科创证券"}, report["sha256"])
        assert not capture_sse_names(conn, tmp_path / "raw", client, session)["added"]
        wrong_day = True
        with pytest.raises(ValueError, match="不同交易日"):
            capture_sse_names(conn, tmp_path / "raw", client, session)
        assert conn.execute("SELECT count(*) FROM sse_disclosed_name_archive").fetchone()[0] == 1
