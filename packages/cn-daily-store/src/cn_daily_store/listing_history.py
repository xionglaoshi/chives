"""Capture complete exchange removal lists and read known listing intervals."""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import sqlite3
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode

from .db import SHANGHAI
from .http import FetchError, HttpClient
from .limits import ALL_BOARDS
from .sources import board_for_digits

SSE_LIST = "https://www.sse.com.cn/assortment/stock/list/delisting/"
SZSE_LIST = "https://www.szse.cn/market/stock/suspend/index.html"


@dataclass(frozen=True)
class Listing:
    code: str
    board: str
    listed_on: str
    removed_on: str | None

    def includes(self, session: str) -> bool:
        return self.listed_on <= session and (self.removed_on is None or session < self.removed_on)


def _page(exchange: str, number: int) -> tuple[str, str]:
    if exchange == "SH":
        query = {
            "sqlId": "COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L", "isPagination": "true",
            "STOCK_TYPE": "1,2,8", "COMPANY_STATUS": "3", "type": "inParams",
            "pageHelp.cacheSize": "1", "pageHelp.beginPage": number, "pageHelp.endPage": number,
            "pageHelp.pageNo": number, "pageHelp.pageSize": "500",
        }
        return "https://query.sse.com.cn/sseQuery/commonQuery.do?" + urlencode(query), SSE_LIST
    query = {"SHOWTYPE": "JSON", "CATALOGID": "1793_ssgs", "TABKEY": "tab2", "PAGENO": number}
    return "https://www.szse.cn/api/report/ShowReport/data?" + urlencode(query), SZSE_LIST


def _page_data(exchange: str, document: object) -> tuple[int, int, int, list[dict]]:
    try:
        if exchange == "SH":
            p = document["pageHelp"]
            return int(p["pageNo"]), int(p["pageCount"]), int(p["total"]), document["result"]
        tab = next(item for item in document if item["metadata"]["tabkey"] == "tab2")
        p = tab["metadata"]
        return int(p["pageno"]), int(p["pagecount"]), int(p["recordcount"]), tab["data"]
    except (AttributeError, KeyError, StopIteration, TypeError, ValueError) as exc:
        raise FetchError("invalid_json", f"{exchange} 终止上市清单缺少分页元数据") from exc


def _parse_listing(exchange: str, row: dict) -> Listing | None:
    if exchange == "SH":
        if row["STATE_CODE"] != "3" or row["STATE_CODE_STOCK"] != "6":
            raise ValueError("上交所列表包含未确认终止上市的证券")
        if row["STOCK_TYPE"] == "2":
            return None
        digits, listed, removed = row["A_STOCK_CODE"], row["LIST_DATE"], row["DELIST_DATE"]
    else:
        digits, listed, removed = row["zqdm"], row["ssrq"], row["zzrq"]
        if re.fullmatch(r"200[0-9]{3}", digits):
            return None
    board = board_for_digits(digits) if re.fullmatch(r"[0-9]{6}", digits) else None
    if not board or (board in ("sh_main", "star")) != (exchange == "SH"):
        raise ValueError(f"{exchange} 终止上市清单证券代码无效：{digits!r}")
    start = date.fromisoformat(listed)
    end = date.fromisoformat(removed)
    if end <= start:
        raise ValueError(f"{digits} 上市区间无效")
    return Listing(f"{digits}.{exchange}", board, start.isoformat(), end.isoformat())


def refresh_listings(conn: sqlite3.Connection, client: HttpClient, archive_dir: Path) -> dict:
    """Fetch both venues before replacing any usable listing snapshot."""
    pages, listings = [], {}
    counts = {}
    for exchange in ("SH", "SZ"):
        number, last, total = 1, 1, None
        collected = 0
        count = 0
        while number <= last:
            url, referer = _page(exchange, number)
            body = client.get_json(url, headers={"Referer": referer})
            page, last_page, declared, rows = _page_data(exchange, body)
            if (page != number or not number <= last_page <= 100 or not isinstance(rows, list)
                or declared <= 0 or total is not None and (declared, last_page) != (total, last)):
                raise FetchError("invalid_json", f"{exchange} 终止上市清单分页不一致")
            last, total = last_page, declared
            pages.append({"url": url, "response": body})
            for raw in rows:
                count += 1
                record = _parse_listing(exchange, raw)
                if record is None:
                    continue
                key = record.code, record.listed_on
                if key in listings:
                    raise ValueError(f"{record.code} 终止上市清单重复上市区间")
                listings[key] = record
                collected += 1
            number += 1
        if count != total or not collected:
            raise FetchError("invalid_json", f"{exchange} 终止上市清单页数或总数不完整")
        counts[exchange] = {"rawRows": count, "aShares": collected}

    observed = datetime.now(SHANGHAI).isoformat(timespec="microseconds")
    payload = json.dumps({"observedAt": observed, "pages": pages}, ensure_ascii=False, separators=(",", ":")).encode()
    digest = hashlib.sha256(payload).hexdigest()
    target = archive_dir / f"{observed[:10]}-{digest}.json.gz"
    archive_dir.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=archive_dir, delete=False) as temporary:
        temporary.write(gzip.compress(payload, mtime=0))
        temporary_path = Path(temporary.name)
    temporary_path.replace(target)
    with conn:
        conn.execute("INSERT INTO listing_archive VALUES(?,?,?,?)",
                     (digest, observed, sum(item["rawRows"] for item in counts.values()), target.name))
        conn.executemany("INSERT INTO ended_listing VALUES(?,?,?,?,?)",
                         [(digest, row.code, row.board, row.listed_on, row.removed_on) for row in listings.values()])
    return {"observedAt": observed, "sha256": digest, "file": str(target), "counts": counts}


def ended_listings(conn: sqlite3.Connection, *, as_of: datetime) -> tuple[dict[str, list[Listing]], str | None]:
    """Only use a census that was available by the decision cutoff."""
    if as_of.utcoffset() is None:
        raise ValueError("上市区间查询需要带时区的截止时点")
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='listing_archive'").fetchone():
        return {}, None
    cutoff = as_of.astimezone(SHANGHAI).isoformat(timespec="microseconds")
    header = conn.execute(
        "SELECT sha256 FROM listing_archive WHERE observed_at<=? ORDER BY observed_at DESC,sha256 LIMIT 1", (cutoff,),
    ).fetchone()
    if header is None:
        return {}, None
    rows = conn.execute(
        """SELECT code,board,listed_on,removed_on FROM ended_listing WHERE archive_sha256=?
        ORDER BY code,listed_on""", (header[0],),
    )
    intervals: dict[str, list[Listing]] = {}
    for row in rows:
        entry = Listing(*row)
        intervals.setdefault(entry.code, []).append(entry)
    return intervals, header[0]


def listings_on(conn: sqlite3.Connection, session: str, *, as_of: datetime) -> tuple[dict[str, Listing], str | None]:
    """Combine matching listing episodes and reject overlapping identities."""
    members, sha256 = listing_universes(conn, (session,), as_of=as_of)
    return members[session], sha256


def listing_universes(conn: sqlite3.Connection, sessions: Iterable[str], *, as_of: datetime
                      ) -> tuple[dict[str, dict[str, Listing]], str | None]:
    """Resolve dated membership for several sessions from one listing archive."""
    ended, sha256 = ended_listings(conn, as_of=as_of)
    listing_intervals = {
        (entry.code, entry.listed_on): entry for episodes in ended.values() for entry in episodes
    }
    for code, board, listed, removed in conn.execute(
        "SELECT code,board,list_date,delist_date FROM securities WHERE list_date IS NOT NULL AND list_date<>''",
    ):
        if board not in ALL_BOARDS:
            continue
        # The old market master may carry a B-share listing date for a mixed
        # A/B company. A matching termination day identifies the same episode.
        if removed and any(entry.removed_on == removed for entry in ended.get(code, ())):
            continue
        listing_intervals.setdefault((code, listed), Listing(code, board, listed, removed or None))
    universes = {}
    for session in sessions:
        day = date.fromisoformat(session).isoformat()
        active: dict[str, Listing] = {}
        ambiguous: set[str] = set()
        for listing in listing_intervals.values():
            if not listing.includes(day):
                continue
            # CNINFO 1222544408. Preserve the IPO date without revealing a future transition.
            if listing.code == "302132.SZ" and day < "2025-02-17":
                listing = Listing("300114.SZ", listing.board, listing.listed_on, None)
            elif listing.code == "300114.SZ" and day >= "2025-02-17":
                continue
            if (listing.code == "300114.SZ" and listing.code in active
                    and active[listing.code].listed_on == listing.listed_on):
                continue
            if listing.code in active:
                ambiguous.add(listing.code)
            active[listing.code] = listing
        for code in ambiguous:
            del active[code]
        universes[session] = active
    return universes, sha256


def prepare_listed_securities(conn: sqlite3.Connection, session: str, *, as_of: datetime) -> str | None:
    """Expose the same dated membership to raw SQL without changing shared data."""
    members, sha256 = listings_on(conn, session, as_of=as_of)
    conn.execute("CREATE TEMP TABLE listed_securities(code TEXT PRIMARY KEY, list_date TEXT NOT NULL)")
    conn.executemany("INSERT INTO listed_securities VALUES(?,?)", [
        (row.code, row.listed_on) for row in members.values()
    ])
    return sha256
