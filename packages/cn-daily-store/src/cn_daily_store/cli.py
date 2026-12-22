"""Command line entry point: ``cn-daily-store backfill|update|check|stats|init``."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

from .db import SHANGHAI, connect, default_db_path, init_db, init_schema
from .delisting import read_notice, store_notices
from .ended_history import capture_ended_history
from .ingest import DEFAULT_START, backfill, update, ensure_securities
from .sources import CurrentListSource
from .http import HttpClient
from .listing_history import refresh_listings
from .name_history import capture_name_changes
from .published_names import CollateralConfirmation, capture_margin_names, import_collateral_names, import_published_names
from .quality import run_check, summary_lines, write_report
from .session_status import capture_status, read_archive, status_on, store_archive
from .store import DailyStore
from .sse_names import capture_sse_names


def _codes(raw: str | None) -> list[str] | None:
    if not raw:
        return None
    parts = [part.strip().upper() for part in raw.replace(";", ",").split(",") if part.strip()]
    out: list[str] = []
    for part in parts:
        if "." in part:
            out.append(part)
        elif len(part) == 6 and part.isdigit():
            out.append(f"{part}.SH" if part.startswith("6") else f"{part}.SZ")
        else:
            raise SystemExit(f"bad code: {part}")
    return out


def _db(args: argparse.Namespace) -> Path:
    return Path(args.db).expanduser() if args.db else default_db_path()


def _cmd_capture_names(args: argparse.Namespace) -> int:
    conn = connect(_db(args))
    try:
        init_schema(conn)
        counts = ensure_securities(conn, CurrentListSource(HttpClient(timeout=8, max_attempts=2)))
        print(json.dumps({"refreshed": bool(counts), "boards": counts}, ensure_ascii=False))
        return 0
    finally:
        conn.close()


def _cmd_init(args: argparse.Namespace) -> int:
    path = init_db(_db(args))
    print(f"initialized {path}")
    return 0


def _cmd_import_published_names(args: argparse.Namespace) -> int:
    path = _db(args)
    conn = connect(path)
    try:
        init_schema(conn)
        receipt = import_published_names(conn, path.parent / "published-names", args.pdf, args.source_url, args.session)
    finally:
        conn.close()
    print(json.dumps(receipt, ensure_ascii=False))
    return 0


def _cmd_capture_margin_names(args: argparse.Namespace) -> int:
    path = _db(args)
    conn = connect(path)
    try:
        init_schema(conn)
        receipt = capture_margin_names(conn, path.parent / "published-names", HttpClient(), args.session)
    finally:
        conn.close()
    print(json.dumps(receipt, ensure_ascii=False))
    return 0


def _cmd_import_collateral_names(args: argparse.Namespace) -> int:
    path = _db(args)
    conn = connect(path)
    try:
        init_schema(conn)
        confirmation = None
        if args.hongta_confirmation:
            url, notice, pdf = args.hongta_confirmation
            confirmation = CollateralConfirmation(url, Path(notice), Path(pdf))
        receipt = import_collateral_names(conn, path.parent / "published-names", args.html, args.source_url,
                                          args.session, confirmation=confirmation)
    finally:
        conn.close()
    print(json.dumps(receipt, ensure_ascii=False))
    return 0


def _cmd_import_status(args: argparse.Namespace) -> int:
    archives = [read_archive(path) for path in args.archives]
    added = set()
    if not args.dry_run:
        conn = connect(_db(args))
        try:
            init_schema(conn)
            for archive in archives:
                if store_archive(conn, archive):
                    added.add(archive.sha256)
        finally:
            conn.close()
    print(json.dumps({
        "dryRun": args.dry_run,
        "archives": [{"session": a.session, "observedAt": a.observed_at,
                      "sha256": a.sha256, "rows": len(a.rows), "added": a.sha256 in added} for a in archives],
    }, ensure_ascii=False))
    return 0


def _cmd_capture_status(args: argparse.Namespace) -> int:
    now = datetime.now(SHANGHAI)
    latest = now.date() if now.time() >= time(15) else now.date() - timedelta(days=1)
    path = _db(args)
    conn = connect(path)
    try:
        init_schema(conn)
        session = args.session or conn.execute("SELECT MAX(date) FROM calendar WHERE date<=?",
                                               (latest.isoformat(),)).fetchone()[0]
        if not session or date.fromisoformat(session) > latest:
            raise ValueError("只可采集已收盘交易日的 BaoStock 状态")
        if not conn.execute("SELECT 1 FROM calendar WHERE date=?", (session,)).fetchone():
            raise ValueError("BaoStock 状态日期须已收入交易日历")
        existing = status_on(conn, session, as_of=now)
        record = capture_status(conn, path.parent / "session-status", session) if not existing or args.force else existing
    finally:
        conn.close()
    print(json.dumps({"session": record.session, "observedAt": record.observed_at, "sha256": record.sha256,
                      "rows": len(record.rows), "skipped": record is existing}, ensure_ascii=False))
    return 0


def _cmd_refresh_listing_history(args: argparse.Namespace) -> int:
    path = _db(args)
    conn = connect(path)
    try:
        init_schema(conn)
        if args.if_due:
            observed = conn.execute("SELECT MAX(observed_at) FROM listing_archive").fetchone()[0]
            if observed and datetime.fromisoformat(observed).date() == datetime.now(SHANGHAI).date():
                print(json.dumps({"skipped": True, "observedAt": observed}))
                return 0
        receipt = refresh_listings(conn, HttpClient(), args.archive_dir or path.parent / "listing-archives")
    finally:
        conn.close()
    print(json.dumps(receipt, ensure_ascii=False))
    return 0


def _cmd_import_delisting_notices(args: argparse.Namespace) -> int:
    notices = [read_notice(path) for path in args.receipts]
    added = 0
    if not args.dry_run:
        path = _db(args)
        conn = connect(path)
        try:
            init_schema(conn)
            added = store_notices(conn, path.parent / "delisting-notices", notices)
        finally:
            conn.close()
    print(json.dumps({"dryRun": args.dry_run, "added": added, "notices": [
        {"code": record.code, "startsOn": record.starts_on, "removedOn": record.removed_on,
         "observedAt": record.observed_at, "sha256": record.sha256} for record in notices
    ]}, ensure_ascii=False))
    return 0


def _cmd_capture_ended_history(args: argparse.Namespace) -> int:
    start, end = args.start, args.end
    if start > end or end > datetime.now(SHANGHAI).date():
        raise ValueError("退市历史补采日期无效")
    path = _db(args)
    conn = connect(path)
    try:
        init_schema(conn)
        result = capture_ended_history(conn, path.parent / "ended-history", start, end)
    finally:
        conn.close()
    print(json.dumps(result, ensure_ascii=False))
    return int(bool(result["pending"]))


def _cmd_refresh_name_history(args: argparse.Namespace) -> int:
    path = _db(args)
    conn = connect(path)
    try:
        init_schema(conn)
        stamp = conn.execute("SELECT MAX(observed_at) FROM name_change_observation").fetchone()[0]
        if args.if_due and stamp and datetime.fromisoformat(stamp).date() == datetime.now(SHANGHAI).date():
            result = {"skipped": True, "observedAt": stamp}
        else:
            result = capture_name_changes(conn, path.parent / "name-changes", HttpClient())
    finally:
        conn.close()
    print(json.dumps(result, ensure_ascii=False))
    return 0


def _cmd_refresh_sse_disclosed_names(args: argparse.Namespace) -> int:
    now = datetime.now(SHANGHAI)
    latest = now.date() if now.time() >= time(16, 30) else now.date() - timedelta(days=1)
    first = args.start or latest - timedelta(days=7)
    last = args.end or latest
    if not date(2017, 1, 1) <= first <= last <= latest:
        raise ValueError("沪市披露简称补采须指定已完成的交易日期范围")
    path = _db(args)
    conn = connect(path)
    client = HttpClient(timeout=10, max_attempts=2)
    try:
        init_schema(conn)
        calendar = [date.fromisoformat(row[0]) for row in conn.execute(
            "SELECT date FROM calendar WHERE date BETWEEN ? AND ? ORDER BY date", (first.isoformat(), last.isoformat()),
        )]
        result = []
        for day in calendar:
            if not args.force and conn.execute("SELECT 1 FROM sse_disclosed_name_archive WHERE session=?",
                                               (day.isoformat(),)).fetchone():
                continue
            result.append(capture_sse_names(conn, path.parent / "sse-disclosed-names", client, day))
    finally:
        conn.close()
    print(json.dumps({"verified": result, "skipped": len(calendar) - len(result)}, ensure_ascii=False))
    return 0


def _cmd_backfill(args: argparse.Namespace) -> int:
    started = date.fromisoformat(args.start) if args.start else DEFAULT_START
    ended = date.fromisoformat(args.end) if args.end else None
    stats = backfill(
        _db(args),
        start=started,
        end=ended,
        codes=_codes(args.codes),
        limit=args.limit,
        force=args.force,
        full_calendar=True,
        refresh_securities=not args.no_securities,
        workers=args.workers,
    )
    print(
        f"backfill done: total={stats.total} done={stats.done} skipped={stats.skipped} "
        f"failed={stats.failed} bars={stats.rows}"
    )
    return 0 if stats.failed == 0 else 1


def _cmd_update(args: argparse.Namespace) -> int:
    target = date.fromisoformat(args.date) if args.date else None
    stats = update(
        _db(args),
        target=target,
        exchange_source=CurrentListSource(HttpClient(timeout=8, max_attempts=2)),
        codes=_codes(args.codes),
        limit=args.limit,
        refresh_securities=not args.no_securities,
    )
    print(
        f"update done: total={stats.total} written_codes={stats.done} skipped={stats.skipped} "
        f"failed={stats.failed} new_bars={stats.rows} factor_refetch={stats.factor_refetch}"
    )
    return 0 if stats.failed == 0 else 1


def _cmd_check(args: argparse.Namespace) -> int:
    path = _db(args)
    report = run_check(path, pool_days=args.pool_days)
    target = Path(args.json).expanduser() if args.json else path.parent / "check_report.json"
    write_report(report, target)
    for line in summary_lines(report):
        print(line)
    print(f"report written to {target}")
    pool = report.get("limit_pool") or {}
    return 0 if pool.get("target_met", False) else 2


def _cmd_stats(args: argparse.Namespace) -> int:
    path = _db(args)
    store = DailyStore(path)
    try:
        conn = connect(path, readonly=True)
        try:
            row = conn.execute(
                "SELECT COUNT(*) AS securities, "
                "(SELECT COUNT(*) FROM bars) AS bars, "
                "(SELECT COUNT(*) FROM calendar) AS calendar "
                "FROM securities"
            ).fetchone()
            boards = {
                str(item["board"]): int(item["n"])
                for item in conn.execute("SELECT board, COUNT(*) AS n FROM securities GROUP BY board")
            }
            first_last = conn.execute(
                "SELECT MIN(date) AS first, MAX(date) AS last FROM bars"
            ).fetchone()
        finally:
            conn.close()
        print(json.dumps(
            {
                "database": str(path),
                "securities": row["securities"],
                "bars": row["bars"],
                "calendar_days": row["calendar"],
                "boards": boards,
                "bars_first": first_last["first"],
                "bars_last": first_last["last"],
                "latest_trading_day": store.latest_trading_day().isoformat() if store.latest_trading_day() else None,
            },
            ensure_ascii=False,
            indent=2,
        ))
        return 0
    finally:
        store.close()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="cn-daily-store", description="Local A-share daily bar store")
    parser.add_argument("--db", help="SQLite path (default runtime/marketdata/daily.sqlite)")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("capture-names", help="observe current exchange names without downloading bars").set_defaults(
        func=_cmd_capture_names)
    init = sub.add_parser("init", help="create the database and schema")
    init.add_argument("--db", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    init.set_defaults(func=_cmd_init)

    status = sub.add_parser("import-session-status", help="verify and store archived BaoStock daily status")
    status.add_argument("archives", type=Path, nargs="+")
    status.add_argument("--dry-run", action="store_true")
    status.set_defaults(func=_cmd_import_status)

    capture = sub.add_parser("capture-session-status", help="archive confirmed daily BaoStock trading status")
    capture.add_argument("--date", dest="session")
    capture.add_argument("--force", action="store_true")
    capture.set_defaults(func=_cmd_capture_status)

    listings = sub.add_parser("refresh-listing-history", help="archive official SSE and SZSE termination lists")
    listings.add_argument("--archive-dir", type=Path)
    listings.add_argument("--if-due", action="store_true")
    listings.set_defaults(func=_cmd_refresh_listing_history)

    delisting = sub.add_parser("import-delisting-notices", help="archive reviewed official delisting notices")
    delisting.add_argument("receipts", type=Path, nargs="+")
    delisting.add_argument("--dry-run", action="store_true")
    delisting.set_defaults(func=_cmd_import_delisting_notices)

    history = sub.add_parser("capture-ended-history", help="recover ended listing bars for dated research")
    history.add_argument("--from", dest="start", type=date.fromisoformat, required=True)
    history.add_argument("--through", dest="end", type=date.fromisoformat, required=True)
    history.set_defaults(func=_cmd_capture_ended_history)

    names = sub.add_parser("refresh-name-history", help="capture official SZSE abbreviation changes for research")
    names.add_argument("--if-due", action="store_true")
    names.set_defaults(func=_cmd_refresh_name_history)

    sse_names = sub.add_parser("refresh-sse-disclosed-names", help="recover dated SSE disclosure names for research")
    sse_names.add_argument("--from", dest="start", type=date.fromisoformat)
    sse_names.add_argument("--through", dest="end", type=date.fromisoformat)
    sse_names.add_argument("--force", action="store_true")
    sse_names.set_defaults(func=_cmd_refresh_sse_disclosed_names)

    published = sub.add_parser("import-published-names", help="verify STCN daily tables for historical research")
    published.add_argument("pdf", type=Path)
    published.add_argument("--date", dest="session", type=date.fromisoformat, required=True)
    published.add_argument("--source-url", required=True)
    published.set_defaults(func=_cmd_import_published_names)

    margin_names = sub.add_parser("capture-sse-margin-names", help="archive dated SSE margin names for historical research")
    margin_names.add_argument("--date", dest="session", type=date.fromisoformat, required=True)
    margin_names.set_defaults(func=_cmd_capture_margin_names)

    collateral_names = sub.add_parser("import-collateral-names", help="verify a dated brokerage collateral list")
    collateral_names.add_argument("html", type=Path)
    collateral_names.add_argument("--date", dest="session", type=date.fromisoformat, required=True)
    collateral_names.add_argument("--source-url", required=True)
    collateral_names.add_argument("--hongta-confirmation", nargs=3, metavar=("公告原址", "公告HTML", "担保品PDF"),
                                  help="verify against a same-day Hongta Securities announcement instead of the next exchange snapshot")
    collateral_names.set_defaults(func=_cmd_import_collateral_names)

    fill = sub.add_parser("backfill", help="backfill history (resumable)")
    fill.add_argument("--start", default=DEFAULT_START.isoformat())
    fill.add_argument("--end")
    fill.add_argument("--limit", type=int)
    fill.add_argument("--codes")
    fill.add_argument("--force", action="store_true")
    fill.add_argument("--workers", type=int, default=3)
    fill.add_argument("--db", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    fill.add_argument("--no-securities", action="store_true")
    fill.set_defaults(func=_cmd_backfill)

    upd = sub.add_parser("update", help="increment the latest trading day")
    upd.add_argument("--date")
    upd.add_argument("--limit", type=int)
    upd.add_argument("--codes")
    upd.add_argument("--no-securities", action="store_true")
    upd.add_argument("--db", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    upd.set_defaults(func=_cmd_update)

    check = sub.add_parser("check", help="run data quality checks")
    check.add_argument("--pool-days", type=int, default=15)
    check.add_argument("--json")
    check.add_argument("--db", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    check.set_defaults(func=_cmd_check)

    stats = sub.add_parser("stats", help="print database summary")
    stats.add_argument("--db", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    stats.set_defaults(func=_cmd_stats)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except KeyboardInterrupt:
        print("interrupted; progress is saved per code", file=sys.stderr)
        return 130
    except Exception as exc:  # noqa: BLE001 - CLI boundary
        print(f"error: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
