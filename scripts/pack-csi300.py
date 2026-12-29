"""Verify 000300.SH minute prices against independently sourced daily closes (offline)."""

import argparse
import hashlib
import json
import os
import pathlib
import sqlite3
import tempfile
from decimal import Decimal

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("calendar", type=pathlib.Path)
p.add_argument("closes", type=pathlib.Path, help="date to CSI 300 daily close JSON")
p.add_argument(
    "minutes", type=pathlib.Path, help="directory containing YYYY-MM-DD.json"
)
p.add_argument(
    "directory", type=pathlib.Path, help="same directory as local minute tapes"
)
args = p.parse_args()


def cents(x):
    value = Decimal(str(x)) * 100
    if not value.is_finite() or value <= 0 or int(value) != value:
        raise ValueError("expected a positive price with at most two decimals")
    return int(value)


db = sqlite3.connect(args.calendar.resolve().as_uri() + "?mode=ro", uri=True)
days = [r[0] for r in db.execute("select date from calendar order by date")]
db.close()
previous = dict(zip(days[1:], days))
closes = json.loads(args.closes.read_text(encoding="utf-8"))
results = []
for file in sorted(args.minutes.glob("????-??-??.json")):
    row = json.loads(file.read_text(encoding="utf-8"))
    day = file.stem
    if row["date"] != day or row["code"] != "000300.SH" or day not in previous:
        raise ValueError(f"unexpected index or date {day}")
    # 09:31..11:30, 13:01..15:00, minute-end (no 09:30 auction observation).
    prices = [cents(x) for x in row["prices"]]
    prev = cents(closes[previous[day]])
    close = cents(closes[day])
    if len(prices) != 240 or abs(prices[-1] - close) > 1:
        raise ValueError(f"missing minutes or index close mismatch {day}")
    source = row["source"]
    if not isinstance(source, str) or not source.strip():
        raise ValueError("missing index source")
    a = [day, prev, prices, close, source]
    data = json.dumps(a, ensure_ascii=False, separators=(",", ":")).encode()
    results.append([*a, hashlib.sha256(data).hexdigest()])
if not results:
    raise ValueError("no minute prices")
args.directory.mkdir(parents=True, exist_ok=True)
payload = {"schema": 1, "code": "000300.SH", "days": results}
with tempfile.NamedTemporaryFile(dir=args.directory, delete=False) as f:
    f.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode())
    f.flush()
    os.fsync(f.fileno())
tmp = pathlib.Path(f.name)
if json.loads(tmp.read_bytes()) != payload:
    raise ValueError("readback mismatch")
tmp.replace(args.directory / "000300.SH.json")
print(len(results), results[0][0], results[-1][0])
