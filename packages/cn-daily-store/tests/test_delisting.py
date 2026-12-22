from __future__ import annotations

import hashlib
import json
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from cn_daily_store.db import connect
from cn_daily_store.delisting import consolidation_on, read_notice, store_notices
from conftest import make_db


def test_delisting_notice_preserves_time_boundaries_and_confirmed_revisions(tmp_path: Path) -> None:
    listed = tmp_path / "original.pdf"
    receipt = tmp_path / "receipt.json"
    official = "https://static.cninfo.com.cn/finalpage/2026-09-22/test.PDF"
    observation = datetime.fromisoformat("2026-09-22T11:20:00+08:00")

    def verified(raw: bytes, **changes):
        listed.write_bytes(raw)
        fields = dict(code="301139.SZ", decisionOn="2026-09-21", publishedOn="2026-09-22",
                      observedAt=observation.isoformat(), startsOn="2026-09-30", removedOn=None,
                      url=official, original=listed.name, sha256=hashlib.sha256(raw).hexdigest())
        receipt.write_text(json.dumps(fields | changes))
        return read_notice(receipt, now=observation + timedelta(days=60))

    start_notice = verified(b"opening announcement")
    end_observation = observation + timedelta(days=36)
    end_notice = verified(b"termination confirmation", publishedOn="2026-10-28",
                          observedAt=end_observation.isoformat(), removedOn="2026-10-28")
    no_phase = verified(b"direct delisting", code="688496.SH", startsOn=None, removedOn="2026-10-11")
    conflicting = verified(b"described as direct delisting", startsOn=None, removedOn="2026-10-28")
    archive = tmp_path / "archive"
    with connect(make_db(tmp_path)) as conn:
        assert store_notices(conn, archive, [start_notice, end_notice, no_phase, conflicting]) == 4
        assert store_notices(conn, archive, [start_notice]) == 0
        assert (archive / end_notice.sha256).read_bytes() == end_notice.original
        assert not consolidation_on(conn, "2026-09-29", as_of=observation)
        assert not consolidation_on(conn, "2026-09-30", as_of=observation - timedelta(microseconds=1))
        assert consolidation_on(conn, "2026-09-30", as_of=observation) == {"301139.SZ": (start_notice.sha256,)}
        assert consolidation_on(conn, "2026-10-28", as_of=observation) == {"301139.SZ": (start_notice.sha256,)}
        assert consolidation_on(conn, "2026-10-27", as_of=end_observation) == {"301139.SZ": (end_notice.sha256,)}
        assert not consolidation_on(conn, "2026-10-28", as_of=end_observation)
        # A confirmed exchange census can end a still open issuer interval.
        with conn:
            conn.execute("INSERT INTO listing_archive VALUES(?,?,?,?)",
                         ("official", observation.isoformat(timespec="microseconds"), 1, "list.json"))
            conn.execute("INSERT INTO ended_listing VALUES(?,?,?,?,?)",
                         ("official", "301139.SZ", "chinext", "2022-07-15", "2026-10-28"))
        assert not consolidation_on(conn, "2026-10-28", as_of=observation)
        with pytest.raises(ValueError, match="条款冲突"):
            store_notices(conn, archive, [replace(start_notice, starts_on="2026-09-29")])
        with pytest.raises(ValueError, match="原件损坏"):
            (archive / end_notice.sha256).write_bytes(b"wrong bytes")
            store_notices(conn, archive, [end_notice])
    with pytest.raises(ValueError, match="摘要不符"):
        verified(b"different bytes", sha256=start_notice.sha256)
    with pytest.raises(ValueError, match="时间顺序"):
        verified(b"late notice", publishedOn="2026-10-28")
