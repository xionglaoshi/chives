"""Timestamped daily status from BaoStock's unadjusted all-stock archive.

The daily values describe the named session. The archive timestamp determines
when a local consumer may first use them. Neither an ST flag nor a transaction
is proof that the instrument was outside a delisting-consolidation period.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import sqlite3
import sys
from contextlib import redirect_stdout
from dataclasses import dataclass, field
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation
from pathlib import Path
from tempfile import NamedTemporaryFile

from .db import SHANGHAI, exchange_observation_time
from .sources import board_for_digits

SOURCE = "BaoStock.query_daily_history_k_AStock"
FIELDS = ("date", "code", "adjustflag", "tradestatus", "isST", "close", "preclose")
VALUATION_FIELDS = ("peTTM", "pbMRQ")


@dataclass(frozen=True)
class SessionStatus:
    trading: bool
    st: bool
    close: Decimal
    reference_close: Decimal

    def agrees_with_bar(self, close: float | None, volume: int | None) -> bool:
        if self.trading != bool(volume and volume > 0):
            return False
        return close is None or Decimal(str(close)) == self.close


@dataclass(frozen=True)
class SessionStatusArchive:
    session: str
    observed_at: str
    sha256: str
    rows: dict[str, SessionStatus]
    valuation_ratios: dict[str, tuple[Decimal | None, Decimal | None]] = field(default_factory=dict)


def _ratio(raw: str) -> Decimal | None:
    try:
        value = Decimal(raw)
    except (TypeError, InvalidOperation):
        return None
    return value if value.is_finite() else None


def _value(raw: str) -> Decimal:
    try:
        value = Decimal(raw)
    except (TypeError, InvalidOperation):
        raise ValueError("价格字段无效") from None
    if not value.is_finite() or value <= 0:
        raise ValueError("价格字段须为有效正值")
    return value


def read_archive(path: Path, *, now: datetime | None = None, include_valuation: bool = False) -> SessionStatusArchive:
    maximum_size = 16 * 1024 * 1024
    with gzip.open(path, "rb") as source:
        payload = source.read(maximum_size + 1)
    if len(payload) > maximum_size:
        raise ValueError("交易状态归档超过大小上限")
    document = json.loads(payload)
    session = date.fromisoformat(document["day"])
    observed = exchange_observation_time(document["observedAt"])
    if not observed or not datetime.combine(session, time(15), tzinfo=SHANGHAI) <= observed <= (now or datetime.now(SHANGHAI)):
        raise ValueError("交易状态归档时间不在有效范围内")
    fields = document["fields"]
    if not isinstance(fields, list) or len(fields) != len(set(fields)) or not all(key in fields for key in FIELDS):
        raise ValueError("交易状态归档缺少必需字段")
    columns = [fields.index(key) for key in FIELDS]
    rows: dict[str, SessionStatus] = {}
    valuation_ratios = {}
    valuation_columns = ([fields.index(key) for key in VALUATION_FIELDS]
                         if include_valuation and all(key in fields for key in VALUATION_FIELDS) else [])
    for row in document["rows"]:
        if not isinstance(row, list) or len(row) != len(fields):
            raise ValueError("交易状态归档行结构不符")
        day, symbol, adjusted, trading, st, close, reference = (row[column] for column in columns)
        match = re.fullmatch(r"(sh|sz)\.([0-9]{6})", symbol)
        board = board_for_digits(match[2]) if match else None
        if not match or not board or (board in ("sh_main", "star")) != (match[1] == "sh"):
            raise ValueError(f"交易状态包含不支持的沪深 A 股代码 {symbol!r}")
        code = f"{match[2]}.{match[1].upper()}"
        if (day != session.isoformat() or code in rows or adjusted != "3"
            or trading not in ("0", "1") or st not in ("0", "1")):
            raise ValueError(f"{code} 日期、复权或状态字段无效")
        rows[code] = SessionStatus(trading == "1", st == "1", _value(close), _value(reference))
        if valuation_columns and trading == "1":
            pe, pb = (_ratio(row[column]) for column in valuation_columns)
            valuation_ratios[code] = pe, pb
    if not rows:
        raise ValueError("交易状态归档为空")
    return SessionStatusArchive(
        session.isoformat(), observed.isoformat(timespec="microseconds"), hashlib.sha256(payload).hexdigest(),
        rows, valuation_ratios,
    )


def store_archive(conn: sqlite3.Connection, archive: SessionStatusArchive) -> bool:
    """Store one checked snapshot and its rows atomically. Return whether added."""
    with conn:
        if conn.execute("SELECT 1 FROM security_status_archives WHERE sha256=?", (archive.sha256,)).fetchone():
            return False
        conn.execute(
            "INSERT INTO security_status_archives VALUES(?,?,?,?,?)",
            (archive.session, archive.observed_at, SOURCE, archive.sha256, len(archive.rows)),
        )
        conn.executemany(
            "INSERT INTO security_status_rows VALUES(?,?,?,?,?,?)",
            [(archive.sha256, code, item.trading, item.st, str(item.close), str(item.reference_close))
             for code, item in archive.rows.items()],
        )
    return True


def _bao_daily(session: str) -> tuple[list[str], list[list[str]]]:
    import baostock

    # The client prints connection notices even when the command emits JSON.
    with redirect_stdout(sys.stderr):
        login = baostock.login()
        if login.error_code != "0":
            raise RuntimeError(f"BaoStock 登录失败：{login.error_msg}")
        try:
            response = baostock.query_daily_history_k_AStock(date=session)
            rows = []
            while response.error_code == "0" and response.next():
                rows.append(response.get_row_data())
            if response.error_code != "0":
                raise RuntimeError(f"BaoStock {session} 日线状态查询失败：{response.error_msg}")
            return response.fields, rows
        finally:
            baostock.logout()


def capture_status(conn: sqlite3.Connection, directory: Path, session: str, fetch=_bao_daily) -> SessionStatusArchive:
    fields, rows = fetch(session)
    observed = datetime.now(SHANGHAI)
    payload = json.dumps({"day": session, "observedAt": observed.isoformat(), "fields": fields, "rows": rows},
                         ensure_ascii=False, separators=(",", ":")).encode()
    directory.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(dir=directory, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(gzip.compress(payload, mtime=0))
        archive = read_archive(temporary, now=observed)
        # A short or incomplete upstream response may not supersede a full daily snapshot.
        stored_codes = {code for code, in conn.execute("SELECT code FROM bars WHERE date=?", (session,))}
        if stored_codes and len(stored_codes & archive.rows.keys()) / len(stored_codes) < .95:
            raise ValueError(f"{session} BaoStock 状态与本机当日日线重合不足 95%")
        destination = directory / f"{archive.sha256}.json.gz"
        if destination.exists():
            if read_archive(destination, now=observed).sha256 != archive.sha256:
                raise ValueError("已归档的 BaoStock 原件与摘要不符")
        else:
            temporary.replace(destination)
        store_archive(conn, archive)
        return archive
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def status_on(conn: sqlite3.Connection, session: str, *, as_of: datetime) -> SessionStatusArchive | None:
    """Load one complete version. Missing symbols stay missing after revision."""
    if as_of.utcoffset() is None:
        raise ValueError("交易状态查询需要带时区的截止时点")
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='security_status_archives'").fetchone():
        return None
    header = conn.execute(
        "SELECT observed_at, sha256, rows FROM security_status_archives "
        "WHERE session=? AND source=? AND observed_at<=? "
        "ORDER BY observed_at DESC LIMIT 1",
        (date.fromisoformat(session).isoformat(), SOURCE, as_of.astimezone(SHANGHAI).isoformat(timespec="microseconds")),
    ).fetchone()
    if header is None:
        return None
    observed, sha256, expected = header
    rows = {
        code: SessionStatus(bool(trading), bool(st), Decimal(close), Decimal(reference))
        for code, trading, st, close, reference in conn.execute(
            "SELECT code,trading,st,close,reference_close FROM security_status_rows WHERE archive_sha256=?", (sha256,),
        )
    }
    if len(rows) != expected:
        raise ValueError("交易状态归档行数与登记回执冲突")
    return SessionStatusArchive(session, observed, sha256, rows)
