from __future__ import annotations

import gzip
import json
import sqlite3
from datetime import datetime
from pathlib import Path

import pytest

from cn_daily_store.db import SHANGHAI, connect, init_schema
from cn_daily_store.session_status import FIELDS, capture_status, read_archive, status_on, store_archive


def test_status_snapshots_respect_the_actual_observation_time_and_revisions(tmp_path: Path) -> None:
    path = tmp_path / "evidence.json.gz"
    day = "2026-07-06"
    first = "2026-07-06T07:35:00.000001+00:00"
    document = {
        "day": day,
        "observedAt": first,
        "fields": ["date", "code", "adjustflag", "tradestatus", "isST", "close", "preclose"],
        "rows": [[day, "sh.600001", "3", "0", "1", "10.00", "10.00"],
                 [day, "sz.302132", "3", "1", "0", "21.00", "20.00"]],
    }

    def write(observed_at: str):
        document["observedAt"] = observed_at
        path.write_bytes(gzip.compress(json.dumps(document).encode()))
        return read_archive(path)

    initial = write(first)
    with connect(tmp_path / "daily.sqlite") as conn:
        init_schema(conn)
        assert store_archive(conn, initial)
        assert not store_archive(conn, initial)
        assert status_on(conn, day, as_of=datetime.fromisoformat("2026-07-06T07:35:00+00:00")) is None
        archive = status_on(conn, day, as_of=datetime.fromisoformat(first))
        assert archive == initial
        halted = archive.rows["600001.SH"]
        assert halted.st and not halted.trading and halted.agrees_with_bar(None, None)
        assert not halted.agrees_with_bar(10.0, 1)
        assert archive.rows["302132.SZ"].agrees_with_bar(21.0, 1000)

        document["rows"].pop(0)
        revised = write("2026-07-06T07:36:00+00:00")
        assert store_archive(conn, revised)
        second = datetime.fromisoformat("2026-07-06T15:36:00+08:00")
        assert status_on(conn, day, as_of=second) == revised
        assert status_on(conn, day, as_of=datetime.fromisoformat(first)) == initial

        document["rows"][0][5] = "22.00"
        conflict = write("2026-07-06T07:36:00+00:00")
        with pytest.raises(sqlite3.IntegrityError):
            store_archive(conn, conflict)
        assert status_on(conn, day, as_of=second) == revised

    document["rows"][0][2] = "2"
    with pytest.raises(ValueError, match="复权"):
        write(first)


def test_capture_keeps_raw_evidence_and_rejects_short_replacement(tmp_path: Path) -> None:
    day = "2026-07-06"
    first = [day, "sh.600001", "3", "0", "1", "10", "10"]
    second = [day, "sz.302132", "3", "1", "0", "21", "20"]
    directory = tmp_path / "archives"
    with connect(tmp_path / "daily.sqlite") as conn:
        init_schema(conn)
        conn.executemany(
            "INSERT INTO bars(code,date,open,high,low,close,volume,amount,adj_factor) VALUES(?,?,?,?,?,?,?,?,?)",
            [(code, day, close, close, close, close, volume, 0, 1)
             for code, close, volume in (("600001.SH", 10, 0), ("302132.SZ", 21, 1000))],
        )
        record = capture_status(conn, directory, day, lambda _: (list(FIELDS), [first, second]))
        raw = directory / f"{record.sha256}.json.gz"
        assert read_archive(raw) == record
        assert json.loads(gzip.decompress(raw.read_bytes()))["rows"] == [first, second]
        with pytest.raises(ValueError, match="重合不足"):
            capture_status(conn, directory, day, lambda _: (list(FIELDS), [first]))
        assert status_on(conn, day, as_of=datetime.now(SHANGHAI)) == record
        assert list(directory.iterdir()) == [raw]
