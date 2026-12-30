"""Read completed sessions for the research tab. No minute factors, account or order inputs."""
from __future__ import annotations

from datetime import date, datetime
import json
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packages/cn-daily-store/src"))
from cn_daily_store.limits import (MAIN_BOARDS, is_delisting_name, is_st_name, limit_price_from,
                                   limit_ratio_for, round_half_up_to_cent)
from cn_daily_store.session_status import status_on
from cn_daily_store.db import SHANGHAI


def read_window(db, sessions, as_of):
    """Require an exact session list. Never slide past a missing day to find more hits."""
    if not 1 <= len(sessions) <= 5 or sorted(set(sessions)) != sessions:
        raise ValueError("invalid lookback")
    end = date.fromisoformat(sessions[-1])
    local = as_of.astimezone(SHANGHAI)
    if end > local.date() or end == local.date() and local.hour < 15:
        raise ValueError("session still open")
    days = [r[0] for r in db.execute(
        "SELECT date FROM calendar WHERE date<=? ORDER BY date DESC LIMIT ?", (sessions[-1], len(sessions)+5))]
    days.reverse()
    if days[5:] != sessions:
        raise ValueError("trading calendar unavailable")
    hits, missing, latest = {}, [], {}
    for i, session in enumerate(sessions):
        archive = status_on(db, session, as_of=as_of)
        if not archive or not archive.rows:
            missing.append(session)
            continue
        observed = set()
        disputed = False
        for code, name, board, listed, high, close, volume in db.execute("""
            SELECT b.code,s.name,s.board,s.list_date,b.high,b.close,b.volume
              FROM bars b LEFT JOIN securities s USING(code) WHERE b.date=?""", (session,)):
            state = archive.rows.get(code)
            if not state or not state.agrees_with_bar(close, volume):
                disputed = True
                continue
            observed.add(code)
            if not state.trading or is_delisting_name(name):
                continue
            if not listed or not name or not (high >= close > 0 and state.reference_close > 0):
                disputed = True
                continue
            if session == sessions[-1]:
                latest[code] = close
            # The first five listing sessions have no ordinary daily price limit.
            if listed > days[i]:
                continue
            day = date.fromisoformat(session)
            ratio = limit_ratio_for(board, day, state.st)
            if ratio is None:
                disputed = True
                continue
            ceiling = limit_price_from(state.reference_close, ratio)
            if round_half_up_to_cent(high) > ceiling:
                disputed = True
                continue
            if round_half_up_to_cent(high) != ceiling:
                continue
            item = hits.setdefault(code, dict(code=code, name=name, dates=[]))
            item["dates"].append(session)
            item.update(limit=float(ceiling), sealed=round_half_up_to_cent(close)==ceiling,
                        close=close, main=board in MAIN_BOARDS and not state.st and not is_st_name(name))
        if disputed or any(state.trading and code not in observed for code, state in archive.rows.items()):
            missing.append(session)
    for code, item in hits.items():
        if code in latest:
            item["latest"] = latest[code]
    return dict(missing=missing, stocks=list(hits.values()))


if __name__ == "__main__":
    db = sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro", uri=True, timeout=1)
    try:
        db.execute("BEGIN")
        data = read_window(db, sys.argv[3:], datetime.fromisoformat(sys.argv[2]))
        print(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")))
    finally:
        db.close()
