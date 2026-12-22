"""Research-only historical abbreviations from confirmed SZSE change boundaries."""

from __future__ import annotations

import hashlib
import io
import json
import re
import sqlite3
import unicodedata
import warnings
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

from openpyxl import load_workbook

from .db import BAO_SNAPSHOT_SOURCE, SHANGHAI, names_on
from .http import HttpClient
from .listing_history import listings_on
from .published_names import published_names_on
from .sources import board_for_digits
from .sse_names import sse_names_on

PROFILE = "https://www.szse.cn/market/stock/changename/"
REPORT = "https://www.szse.cn/api/report/ShowReport"
QUERY = "CATALOGID=SSGSGMXX&TABKEY=tab2"
FIELDS = ("变更日期", "证券代码", "证券简称", "变更前简称", "变更后简称")


def _worksheet_rows(blob: bytes) -> list[tuple[str, ...]]:
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Workbook contains no default style", category=UserWarning)
        book = load_workbook(io.BytesIO(blob), read_only=True, data_only=True)
    try:
        # SZSE's export declares a one-cell sheet range even though the report
        # contains five physical columns and an entire change history.
        sheet = book.active
        sheet.reset_dimensions()
        rows = sheet.iter_rows(max_col=len(FIELDS), values_only=True)
        if next(rows, ()) != FIELDS:
            raise ValueError("深交所简称变更工作簿列名不符")
        return [(str(session).strip(), str(code).strip().zfill(6), *(str(value).strip() if value is not None else ""
                  for value in labels)) for session, code, *labels in rows]
    finally:
        book.close()


def capture_name_changes(conn: sqlite3.Connection, directory: Path, client: HttpClient) -> dict:
    headers = {"Referer": PROFILE}
    workbook = client.get(f"{REPORT}?SHOWTYPE=xlsx&{QUERY}", headers=headers)
    index = client.get(f"{REPORT}/data?SHOWTYPE=JSON&{QUERY}&PAGENO=1", headers=headers)
    observed = datetime.now(SHANGHAI)
    rows = _worksheet_rows(workbook)
    try:
        tab = next(part for part in json.loads(index) if part["metadata"]["tabkey"] == "tab2")
        metadata = tab["metadata"]
        first = [tuple(str(row[field]).strip() for field in ("bgrq", "zqdm", "zqjc", "bgqzqjc", "bghzqjc"))
                 for row in tab["data"]]
        if int(metadata["pageno"]) != 1 or int(metadata["recordcount"]) != len(rows) or not first or first != rows[:len(first)]:
            raise ValueError("深交所简称数据首页和下载全表不一致")
    except (KeyError, StopIteration, TypeError) as exc:
        raise ValueError("深交所简称数据首页结构不符") from exc
    changes = {}
    for session, digits, _, prior, later in rows:
        effective = date.fromisoformat(session)
        if re.fullmatch(r"200[0-9]{3}", digits):
            continue
        if (not re.fullmatch(r"[0-9]{6}", digits) or board_for_digits(digits) not in ("sz_main", "chinext")
            or not prior or not later or effective > observed.date()):
            raise ValueError(f"深交所简称变更记录无效：{digits} {session}")
        key = f"{digits}.SZ", effective.isoformat()
        if key in changes:
            raise ValueError(f"{digits} 存在同日多条简称变更")
        changes[key] = prior, later
    digest = hashlib.sha256(workbook + index).hexdigest()
    directory.mkdir(parents=True, exist_ok=True)
    for suffix, payload in (("xlsx", workbook), ("json", index)):
        path = directory / f"{digest}.{suffix}"
        if not path.exists():
            with NamedTemporaryFile(dir=directory, delete=False) as handle:
                handle.write(payload)
                temporary = Path(handle.name)
            temporary.replace(path)
        if path.read_bytes() != payload:
            raise ValueError("深交所简称归档原件与来源不符")
    with conn:
        stamp = observed.isoformat(timespec="microseconds")
        added = conn.execute("INSERT OR IGNORE INTO name_change_archive VALUES(?,?,?,?)",
                             (digest, stamp, len(rows), len(changes))).rowcount
        if added:
            conn.executemany("INSERT INTO name_change_row VALUES(?,?,?,?,?)", [
                (digest, code, day, prior, later) for (code, day), (prior, later) in changes.items()
            ])
        conn.execute("INSERT INTO name_change_observation VALUES(?,?)", (stamp, digest))
    return {"sha256": digest, "observedAt": observed.isoformat(), "rows": len(rows),
            "aShareRows": len(changes), "codes": len({code for code, _ in changes}), "added": bool(added)}


def _equal_names(first: str, second: str) -> bool:
    return "".join(unicodedata.normalize("NFKC", first).split()).casefold() == "".join(
        unicodedata.normalize("NFKC", second).split()).casefold()


def research_names_on(conn: sqlite3.Connection, day: str, *, as_of: datetime) -> tuple[dict[str, str], str | None]:
    if as_of.utcoffset() is None:
        raise ValueError("历史简称查询需要带时区的截止时间")
    shanghai, shanghai_digest = sse_names_on(conn, day, as_of=as_of)
    published, publisher_digest = published_names_on(conn, day, as_of)
    direct = published | shanghai
    direct_digests = [digest for digest in (shanghai_digest, publisher_digest) if digest]
    direct_digest = (hashlib.sha256(":".join(direct_digests).encode()).hexdigest() if len(direct_digests) > 1
                     else next(iter(direct_digests), None))
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='name_change_observation'").fetchone():
        return direct, direct_digest
    cutoff = as_of.astimezone(SHANGHAI)
    header = conn.execute("SELECT archive_sha256,observed_at FROM name_change_observation WHERE observed_at<=? "
                          "ORDER BY observed_at DESC LIMIT 1", (cutoff.isoformat(timespec="microseconds"),)).fetchone()
    if not header:
        return direct, direct_digest
    digest, observed_at = header
    anchors_on = conn.execute("SELECT MAX(session) FROM security_name_observations "
                              "WHERE session BETWEEN ? AND ? AND observed_at<=? AND code LIKE '%.SZ' AND source<>?",
                              (day, observed_at[:10], observed_at, BAO_SNAPSHOT_SOURCE)).fetchone()[0]
    anchors = names_on(conn, anchors_on, as_of=cutoff) if anchors_on else {}
    if anchors_on:
        for (code,) in conn.execute("SELECT code FROM security_name_observations WHERE session=? AND source=?",
                                    (anchors_on, BAO_SNAPSHOT_SOURCE)):
            anchors.pop(code, None)
    membership = listings_on(conn, day, as_of=cutoff)[0]
    next_session = conn.execute("SELECT MIN(date) FROM calendar WHERE date>?", (day,)).fetchone()[0]
    changes = defaultdict(list)
    for code, effective, prior, later in conn.execute(
        "SELECT code,effective_on,prior_name,next_name FROM name_change_row WHERE archive_sha256=? ORDER BY code,effective_on",
        (digest,),
    ):
        listing = membership.get(code)
        if listing and listing.includes(effective):
            changes[code].append((effective, prior, later))
    result = {}
    for code, history in changes.items():
        previous = next((row for row in reversed(history) if row[0] <= day), None)
        following = next((row for row in history if row[0] > day), None)
        if previous and previous[0] == day:
            result[code] = previous[2]
        elif previous and following and _equal_names(previous[2], following[1]):
            result[code] = previous[2]
        elif not previous and following and following[0] == next_session:
            result[code] = following[1]
        elif previous and not following and code in anchors and membership[code].includes(anchors_on):
            if _equal_names(previous[2], anchors[code]):
                result[code] = previous[2]
    if direct_digest:
        digest = hashlib.sha256(f"{digest}:{direct_digest}".encode()).hexdigest()
    return published | shanghai | result, digest
