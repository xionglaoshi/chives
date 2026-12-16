"""Read only date-specific A-share abbreviations disclosed by the Shanghai exchange."""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import sqlite3
from datetime import date, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode

from .db import SHANGHAI
from .http import HttpClient
from .sources import board_for_digits

PAGE = "https://www.sse.com.cn/disclosure/diclosure/public/dailydata/"
API = "https://query.sse.com.cn/marketdata/tradedata/"
SOURCES = {"sh_main": "queryAllTradeOpenDate.do", "star": "queryKCBTradeInfo.do"}


def capture_sse_names(conn: sqlite3.Connection, archive: Path, client: HttpClient, day: date) -> dict:
    session = day.strftime("%Y%m%d")
    captured = {}
    names = {}
    conflicts = set()
    row_count = 0
    for board, filename in SOURCES.items():
        query = {"tradeDate": session, "flag": "1"}
        if board == "sh_main":
            query["token"] = "QUERY"
        url = f"{API}{filename}?{urlencode(query)}"
        raw = client.get_text(url, headers={"Referer": PAGE})
        body = json.loads(raw)
        if (body.get("tradeDate") != session or body.get("flag") != "1" or body.get("isPagination") != "false"
            or body.get("actionErrors") or body.get("fieldErrors") or not isinstance(body.get("pageHelp"), dict)):
            raise ValueError(f"{day} 上交所 {board} 披露日期或结构不符")
        rows = body["pageHelp"].get("data")
        if rows is None:
            rows = []
        if not isinstance(rows, list):
            raise ValueError("上交所披露返回的数据不是明细行")
        row_count += len(rows)
        for row in rows:
            if row.get("tradeDate") != session:
                raise ValueError("上交所披露包含不同交易日的行")
            if row.get("secType") != "A":
                continue
            digits, name = row.get("secCode"), row.get("secAbbr")
            if not isinstance(digits, str) or not re.fullmatch(r"[0-9]{6}", digits) or board_for_digits(digits) != board:
                raise ValueError("上交所披露的标的代码和板块不一致")
            if not isinstance(name, str) or not name.strip():
                raise ValueError("上交所披露的 A 股简称为空")
            code = f"{digits}.SH"
            name = name.strip()
            if code in names and names[code] != name:
                conflicts.add(code)
            names[code] = name
        captured[board] = {"url": url, "response": raw}
    for code in conflicts:
        names.pop(code)
    payload = json.dumps({"session": day.isoformat(), "pages": captured}, ensure_ascii=False, sort_keys=True).encode()
    digest = hashlib.sha256(payload).hexdigest()
    archive.mkdir(parents=True, exist_ok=True)
    path = archive / f"{digest}.json.gz"
    if not path.exists():
        with NamedTemporaryFile(dir=archive, delete=False) as handle:
            handle.write(gzip.compress(payload, mtime=0))
            temporary = Path(handle.name)
        temporary.replace(path)
    if gzip.decompress(path.read_bytes()) != payload:
        raise ValueError("上交所已保留披露资料与当前摘要不符")
    observed = datetime.now(SHANGHAI)
    with conn:
        added = conn.execute("INSERT OR IGNORE INTO sse_disclosed_name_archive VALUES(?,?,?,?)",
                             (digest, day.isoformat(), observed.isoformat(timespec="microseconds"), row_count)).rowcount
        if added:
            conn.executemany("INSERT INTO sse_disclosed_name VALUES(?,?,?)",
                             [(digest, code, name) for code, name in sorted(names.items())])
    return {"day": day.isoformat(), "sha256": digest, "rows": row_count, "identified": len(names),
            "conflicts": sorted(conflicts), "added": bool(added)}


def sse_names_on(conn: sqlite3.Connection, day: str, *, as_of: datetime) -> tuple[dict[str, str], str | None]:
    if as_of.utcoffset() is None:
        raise ValueError("上海历史简称查询需要带时区的截止时间")
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='sse_disclosed_name_archive'").fetchone():
        return {}, None
    cutoff = as_of.astimezone(SHANGHAI).isoformat(timespec="microseconds")
    row = conn.execute("SELECT sha256 FROM sse_disclosed_name_archive WHERE session=? AND observed_at<=? "
                       "ORDER BY observed_at DESC,sha256 LIMIT 1", (day, cutoff)).fetchone()
    if not row:
        return {}, None
    names = dict(conn.execute("SELECT code,name FROM sse_disclosed_name WHERE archive_sha256=?", (row[0],)))
    return names, row[0]
