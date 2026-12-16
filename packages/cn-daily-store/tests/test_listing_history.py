from __future__ import annotations

import gzip
import hashlib
import json
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from cn_daily_store.db import connect, init_schema
from cn_daily_store.http import FetchError, HttpClient
from cn_daily_store.listing_history import ended_listings, listings_on, prepare_listed_securities, refresh_listings


def test_exchange_census_excludes_b_shares_and_keeps_relisting_gaps(tmp_path: Path) -> None:
    invalid_total = False

    def transport(url, headers, timeout):
        parts = urlsplit(url)
        if parts.hostname == "query.sse.com.cn":
            document = {"pageHelp": {"pageNo": 1, "pageCount": 1, "total": 3},
                        "result": [dict(A_STOCK_CODE=code, DELIST_DATE="20120103", LIST_DATE=listed,
                                        STATE_CODE="3", STATE_CODE_STOCK="6", STOCK_TYPE=stock_type)
                                   for code, listed, stock_type in [
                                       ("600625", "19930106", "1"), ("600625", "19941110", "2"),
                                       ("600001", "19980122", "1"),
                                   ]]}
        else:
            page = int(parse_qs(parts.query)["PAGENO"][0])
            document = [{"metadata": {"tabkey": "tab2", "pageno": page, "pagecount": 2,
                                      "recordcount": 3 if invalid_total and page == 2 else 2},
                         "data": [{"zqdm": "301139" if page == 1 else "200003",
                                   "ssrq": "2022-07-15", "zzrq": "2026-10-28"}]}]
        return json.dumps(document).encode()

    client = HttpClient(min_interval=0, transport=transport)
    path = tmp_path / "market.sqlite"
    with connect(path) as conn:
        init_schema(conn)
        result = refresh_listings(conn, client, tmp_path / "archives")
        assert result["counts"] == {"SH": {"rawRows": 3, "aShares": 2}, "SZ": {"rawRows": 2, "aShares": 1}}
        assert result["sha256"] == hashlib.sha256(gzip.decompress(Path(result["file"]).read_bytes())).hexdigest()
        observed = datetime.fromisoformat(result["observedAt"])
        assert ended_listings(conn, as_of=observed - timedelta(microseconds=1)) == ({}, None)
        conn.executemany("INSERT INTO securities VALUES(?,?,?,?,?,?)", [
            ("600625.SH", "混合股份", "sh_main", "1994-11-10", "2012-01-03", result["observedAt"]),
            ("600001.SH", "重新上市", "sh_main", "2015-01-01", None, result["observedAt"]),
        ])
        conn.commit()
        invalid_total = True
        with pytest.raises(FetchError, match="分页不一致"):
            refresh_listings(conn, client, tmp_path / "archives")
        assert ended_listings(conn, as_of=observed + timedelta(days=1))[1] == result["sha256"]
    with connect(path, readonly=True) as conn:
        members, _ = listings_on(conn, "2011-01-01", as_of=observed)
        assert members["600625.SH"].listed_on == "1993-01-06"
        assert members["600001.SH"].listed_on == "1998-01-22"
        assert not listings_on(conn, "2012-01-03", as_of=observed)[0]
        prepare_listed_securities(conn, "2026-10-27", as_of=observed)
        assert {row[0] for row in conn.execute("SELECT code FROM listed_securities")} == {"301139.SZ","600001.SH"}
        assert set(listings_on(conn, "2026-10-28", as_of=observed)[0]) == {"600001.SH"}
