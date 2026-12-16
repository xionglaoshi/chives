from datetime import datetime, timedelta

import pytest

from cn_daily_store import DailyStore
from cn_daily_store.db import connect
from cn_daily_store.ended_history import archive_history
from conftest import add_bar, make_db


def test_recovered_ended_history_respects_observation_and_keeps_current_bars(tmp_path):
    db = make_db(tmp_path)
    with connect(db) as conn:
        conn.execute("INSERT INTO listing_archive VALUES(?,?,?,?)",
                     ("census", "2020-09-01T00:00:00.000000+08:00", 1, "census.json"))
        conn.execute("INSERT INTO ended_listing VALUES(?,?,?,?,?)",
                     ("census", "002731.SZ", "sz_main", "2015-01-05", "2020-08-25"))
        add_bar(conn, "002731.SZ", "2020-08-20", 10, volume=200)
        conn.commit()
        bars = [dict(date=day, open=3, high=5, low=2, close=4, volume=100, amount=None)
                for day in ("2020-08-20", "2020-08-21")]
        document = dict(code="002731.SZ", listedOn="2015-01-05", removedOn="2020-08-25",
                        barsSource="Tencent newfqkline raw", factorsSource="Sina qfq points",
                        barsObservedAt="2020-09-02T15:00:00+08:00", factorsObservedAt="2020-09-02T15:01:00+08:00",
                        bars=bars, factors=[("1900-01-01", 0.4), ("2020-08-21", 1.0)])
        first = archive_history(conn, tmp_path / "raw", document)
        assert first["added"] and first["rows"] == 2
        assert not archive_history(conn, tmp_path / "raw", document)["added"]
        with pytest.raises(ValueError, match="上市区间"):
            archive_history(conn, tmp_path, document | {"bars": [bars[1] | {"date": "2020-08-25"}]})
        with pytest.raises(ValueError, match="复权因子"):
            archive_history(conn, tmp_path, document | {"factors": [("2020-08-24", 1.0)]})
        revision = document | {"factorsObservedAt": "2020-09-02T15:02:00+08:00",
                               "bars": [bars[0], bars[1] | {"close": 5}]}
        archive_history(conn, tmp_path / "raw", revision)
    observed = datetime.fromisoformat(first["observedAt"])
    with DailyStore(db) as store:
        assert [bar.close for bar in store.bars("002731.SZ", adjust="none")] == [10]
    with DailyStore(db, research_as_of=observed - timedelta(microseconds=1)) as store:
        assert [bar.close for bar in store.bars("002731.SZ", adjust="none")] == [10]
    with DailyStore(db, research_as_of=observed) as store:
        assert [bar.close for bar in store.bars("002731.SZ", adjust="none")] == [10, 4]
    with DailyStore(db, research_as_of=observed + timedelta(minutes=1)) as store:
        assert [bar.close for bar in store.bars("002731.SZ", adjust="none")] == [10, 5]
