"""Dated records reviewed against official delisting notices and retained originals."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, time
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

from .db import SHANGHAI, exchange_observation_time
from .listing_history import ended_listings
from .sources import board_for_digits

OFFICIAL_SITES = {"www.sse.com.cn", "www.szse.cn", "disc.static.szse.cn", "static.cninfo.com.cn"}
MAX_NOTICE_SIZE = 16 * 1024 * 1024


@dataclass(frozen=True)
class Notice:
    code: str
    decision_on: str
    published_on: str
    observed_at: str
    starts_on: str | None
    removed_on: str | None
    url: str
    sha256: str
    original: bytes


def read_notice(receipt: Path, *, now: datetime | None = None) -> Notice:
    record = json.loads(receipt.read_bytes())
    code = record["code"]
    match = re.fullmatch(r"([0-9]{6})\.(SH|SZ)", code)
    board = board_for_digits(match[1]) if match else None
    if not match or not board or (board in ("sh_main", "star")) != (match[2] == "SH"):
        raise ValueError(f"退市公告包含不支持的沪深 A 股代码 {code!r}")
    decision = date.fromisoformat(record["decisionOn"])
    published = date.fromisoformat(record["publishedOn"])
    observed = exchange_observation_time(record["observedAt"])
    if (not observed or decision > published
        or not datetime.combine(published, time.min, SHANGHAI) <= observed <= (now or datetime.now(SHANGHAI))):
        raise ValueError("退市决定、公告和首次取得时间顺序无效")
    start = date.fromisoformat(record["startsOn"]) if record["startsOn"] is not None else None
    removed = date.fromisoformat(record["removedOn"]) if record["removedOn"] is not None else None
    if (start and start < decision) or (removed and removed <= (start or decision)) or (not start and not removed):
        raise ValueError("退市整理期或摘牌日无效")
    url = record["url"]
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc not in OFFICIAL_SITES or not parsed.path.lstrip("/"):
        raise ValueError("退市记录需引用交易所或法定披露平台的公告")
    filename = record["original"]
    if Path(filename).name != filename or filename in ("", ".", ".."):
        raise ValueError("退市公告原件必须位于回执目录内")
    with receipt.with_name(filename).open("rb") as handle:
        original = handle.read(MAX_NOTICE_SIZE + 1)
    digest = hashlib.sha256(original).hexdigest()
    if not 0 < len(original) <= MAX_NOTICE_SIZE or digest != record["sha256"]:
        raise ValueError("退市公告原件与摘要不符")
    return Notice(code, decision.isoformat(), published.isoformat(), observed.isoformat(timespec="microseconds"),
                  start.isoformat() if start else None, removed.isoformat() if removed else None, url, digest, original)


def store_notices(conn: sqlite3.Connection, archive_dir: Path, notices: list[Notice]) -> int:
    archive_dir.mkdir(parents=True, exist_ok=True)
    added = 0
    with conn:
        conn.execute("BEGIN IMMEDIATE")
        for notice in notices:
            fields = (notice.published_on, notice.starts_on, notice.removed_on, notice.url)
            previous = conn.execute(
                "SELECT published_on,starts_on,removed_on,url FROM delisting_notice "
                "WHERE code=? AND decision_on=? AND sha256=?",
                (notice.code, notice.decision_on, notice.sha256),
            ).fetchone()
            if previous is not None and tuple(previous) != fields:
                raise ValueError(f"{notice.code} 同一公告原件的已核对条款冲突")
            target = archive_dir / notice.sha256
            if not target.exists():
                with NamedTemporaryFile(dir=archive_dir, delete=False) as temporary:
                    temporary.write(notice.original)
                    temporary_path = Path(temporary.name)
                temporary_path.replace(target)
            with target.open("rb") as handle:
                if hashlib.sha256(handle.read(MAX_NOTICE_SIZE + 1)).hexdigest() != notice.sha256:
                    raise ValueError(f"{notice.code} 已归档的公告原件损坏")
            if previous is None:
                conn.execute(
                    "INSERT INTO delisting_notice VALUES(?,?,?,?,?,?,?,?)",
                    (notice.sha256, notice.code, notice.decision_on, notice.published_on, notice.observed_at,
                     notice.starts_on, notice.removed_on, notice.url),
                )
                added += 1
    return added


def consolidation_on(conn: sqlite3.Connection, session: str, *, as_of: datetime) -> dict[str, tuple[str, ...]]:
    """Known active intervals and their original hashes, with exclusive removal day."""
    if as_of.utcoffset() is None:
        raise ValueError("退市整理期查询需要带时区的截止时点")
    day = date.fromisoformat(session).isoformat()
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='delisting_notice'").fetchone():
        return {}
    cutoff = as_of.astimezone(SHANGHAI)
    rows = conn.execute(
        """WITH available AS (
            SELECT *, max(published_on) OVER (PARTITION BY code,decision_on) AS newest
            FROM delisting_notice WHERE observed_at<=? AND published_on<=? AND decision_on<=?
        )
        SELECT code,sha256,decision_on FROM available WHERE published_on=newest AND starts_on<=?
        AND (removed_on IS NULL OR removed_on>?) ORDER BY code,sha256""",
        (cutoff.isoformat(timespec="microseconds"), cutoff.date().isoformat(), day, day, day),
    )
    evidence: dict[str, list[str]] = {}
    active = rows.fetchall()
    if not active:
        return {}
    ended, _ = ended_listings(conn, as_of=cutoff)
    for code, sha256, decision in active:
        # Use a separately observed official removal even when the issuer's
        # original notice only gave a projected final session. Do not let an
        # old, open-ended notice carry over into a later listing episode.
        if any(item.listed_on <= decision < item.removed_on <= day for item in ended.get(code, ())):
            continue
        evidence.setdefault(code, []).append(sha256)
    return {code: tuple(hashes) for code, hashes in evidence.items()}
