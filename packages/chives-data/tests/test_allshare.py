import json
from datetime import datetime
from chives_data import allshare as a
from chives_data.codes import normalize_code


def test_symbols_do_not_alias_the_stock():
    assert normalize_code("000985").canonical == "000985.SZ"
    assert normalize_code("sh000985").canonical == a.PRICE
    assert normalize_code("h00985.csi").canonical == a.CODE


class Feed:
    def __init__(self, *rows):
        self.rows = rows

    def request(self, host, endpoint, params, headers):
        assert params["indexCode"] == a.CODE and host == "www.csindex.com.cn"
        return json.dumps({"code": 200, "data": self.rows})


def row(day, value):
    return dict(indexCode=a.CODE, indexNameCn=a.NAME, tradeDate=day.replace("-", ""), close=value)


def test_close_gate_and_atomic_gaps(tmp_path, monkeypatch):
    target, calendar = tmp_path / "cache", tmp_path / "calendar"
    fri, sat, mon = "2026-12-25", "2026-12-26", "2026-12-28"
    calendar.write_text(json.dumps([fri, mon]))
    monkeypatch.setattr(a, "paths", lambda: (target, calendar))
    feed = Feed(row(fri, 100), row(sat, 100), row(mon, 110))
    intraday = datetime.fromisoformat(mon+"T14:59:59+08:00")
    close = intraday.replace(hour=15)
    assert a.snapshot(intraday, feed) == ({fri: 100}, False)
    before = target.read_bytes()
    for bad in [dict(row(mon, 90), indexCode="000985"), row(sat, 100),
                dict(row(mon, 90), indexNameCn="中证全指"), row(mon, 0)]:
        assert a.snapshot(close, Feed(bad)) == ({fri: 100}, True)
        assert target.read_bytes() == before
    assert a.snapshot(close, Feed(row(mon, 100), row(mon, 110))) == ({fri: 100}, True)
    assert a.snapshot(close, feed) == ({fri: 100, mon: 110}, False)
    assert a.snapshot(intraday, feed) == ({fri: 100}, False)

def test_no_legacy_market_defaults():
    """Keep real instruments, dated data catalogues and selected trading rules."""
    import re
    from pathlib import Path
    root = Path(__file__).resolve().parents[3]
    if not (root / "apps/server/src").exists():
        import pytest
        pytest.skip("standalone data package")
    paths = ["apps/server/src", "apps/web/src", "hub", "scripts", "skills"]
    paths.extend(str(d.relative_to(root)) for d in (root / "packages").glob("*/src"))
    paths.append("packages/market-watch-mcp/market_watch_mcp")
    legacy = re.compile(r"沪深\s*(?:300|三百)|000300|(?:csi|hs)[ _-]?300|rel_300|relativeTo300", re.I)
    # Individual instruments, trading rules, or historical constituent partitions.
    exceptions = {
        "api/intraday.ts", "bots/minute-workshop.ts", "ideas/strategy-reports.ts",
        "strategies/minute-archive.ts", "strategies/minute-operation.ts",
        "strategies/minute-replay.ts", "strategies/minute-session.ts",
        "strategies/minute-shadow.ts", "strategies/minute-tape.ts",
        "strategies/morning-feed.ts", "strategies/morning.ts",
        "strategies/selection-signals.ts", "strategies/signal-evidence.ts",
        "strategies/turnaround.ts", "scripts/check-fund-continuity.mjs",
        "scripts/fund_surprise.py", "scripts/replay-intraday.mjs", "scripts/pack-csi300.py",
        "chives_data/codes.py", "portfolio_mcp/risk.py",
    }
    permitted = ('{"csi300": 300, "csi500": 500}', "index-members-csi300-csi500.parquet", "this.indexCloses('000300.SH'",
                 "code:'H00985'|'000300.SH'", "c.minute.coverage(v.trial.years,'csi300')",
                 "plan.intraday.benchmark==='csi300'", '"000300": "沪深300"',
                 '"000300.SH": {', '"沪深300",', '"000300.SH": "沪深300"')
    failures = []
    for folder in paths:
        for file in (root / folder).rglob("*"):
            if file.suffix not in (".ts", ".tsx", ".js", ".mjs", ".py", ".html", ".md"):
                continue
            if file.suffix == ".md" and folder != "skills":
                continue
            if ".test." in file.name or file.name.startswith("test_") or "tests" in file.parts:
                continue
            relative = file.relative_to(root).as_posix()
            if any(relative.endswith("/"+s) or relative == s for s in exceptions):
                continue
            for n, line in enumerate(file.read_text(encoding="utf-8").splitlines(), 1):
                if legacy.search(line) and not any(allow in line for allow in permitted):
                    failures.append((relative, n))
    assert not failures, failures
