"""Local-only HF inventory for the data market. Never included in replay inputs."""
from datetime import date
import hashlib
import json
from pathlib import Path
from threading import Lock

ROOT = Path(__file__).resolve().parents[4]
_LOCK = Lock()


def _index(folder):
    path = folder / "index.json"
    if not path.exists():
        return {}
    if path.is_symlink() or path.stat().st_size > 4_000_000:
        raise ValueError
    data = json.loads(path.read_bytes())
    if not isinstance(data, dict):
        raise ValueError
    return data


def _books(root, days):
    try:
        base, additional, refined = (_index(root / kind) for kind in ("", "additional", "refined"))
    except (ValueError, OSError):
        return set()
    found = set()
    for day in days:
        try:
            if day in additional:
                if day in base or day in refined or additional[day]["limitBasis"] != "official":
                    continue
                folder, meta = root / "additional", additional[day]
            elif day in refined:
                folder, meta = root / "refined", refined[day]
                if (meta["original"] != base[day]["rows"] or type(meta["added"]) is not int
                        or meta["added"] < 0 or meta["rows"] != meta["original"] + meta["added"]):
                    continue
            elif day in base:
                folder, meta = root, base[day]
            else:
                continue
            path = folder / (day + ".json.gz")
            if (type(meta["rows"]) is not int or meta["rows"] <= 0 or path.is_symlink()
                    or not 0 < path.stat().st_size <= 16 * 1024**2):
                continue
            with path.open("rb") as stream:
                if stream.read(2) != b"\x1f\x8b":
                    continue
                stream.seek(0)
                if hashlib.file_digest(stream, "sha256").hexdigest() == meta["sha256"]:
                    found.add(day)
        except (KeyError, TypeError, OSError):
            continue
    return found


def inventory(today):
    import duckdb
    raw = json.loads((ROOT / "config/trade_calendar.json").read_bytes())
    if not isinstance(raw, list) or sorted(set(raw)) != raw:
        raise ValueError
    days = [d for d in raw if date.fromisoformat(d).isoformat() == d and d < today]
    if not days:
        raise ValueError
    end = date.fromisoformat(days[-1])
    try:
        start = end.replace(year=end.year - 3)
    except ValueError:
        start = end.replace(year=end.year - 3, day=28)
    days = [d for d in days if d >= start.isoformat()]
    root = ROOT / "runtime/research-factors"
    result = dict(start=days[0], end=days[-1], total=len(days))

    def record(key, found):
        result[key] = {"days": len(found), "gap": next((d for d in reversed(days) if d not in found), None)}

    with _LOCK, duckdb.connect(config={"threads": 1, "memory_limit": "160MB"}) as con:
        record("books", _books(root / "hf-books", days))
        profile = root / "opening-profile.parquet"
        found = set()
        if profile.is_file() and not profile.is_symlink():
            try:
                rows = con.execute("SELECT DISTINCT date FROM read_parquet(?) WHERE samples>0 "
                                   "AND wind_code IS NOT NULL", [str(profile)]).fetchall()
                found = {d for d, in rows}.intersection(days)
            except duckdb.Error:
                pass
        record("profile", found)
        found = set()
        for day in days:
            path = root / "flow" / (day + ".parquet")
            if not path.is_file() or path.is_symlink():
                continue
            try:
                if con.execute("SELECT 1 FROM read_parquet(?) WHERE date=? AND n_trades>0 "
                               "AND isfinite(amount) AND amount>0 AND wind_code IS NOT NULL LIMIT 1",
                               [str(path), day]).fetchone():
                    found.add(day)
            except duckdb.Error:
                continue
        record("flow", found)
    return result
