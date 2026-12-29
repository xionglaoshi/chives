"""Convert local equity depth parquet files to a private, immutable minute archive.

For each symbol and minute take only the FIRST snapshot strictly after its start.
Never skip an empty opposing book in favour of a later quote.
"""
import argparse
import datetime
import gzip
import hashlib
import json
import re
import tempfile
from itertools import groupby
from pathlib import Path

import pyarrow.parquet as pq


def levels(row, side):
    result = []
    for i in range(1, 6):
        px, qty = row[f"{side}_px{i}"], row[f"{side}_vol{i}"]
        if not px and not qty:
            continue
        if not px or not qty or px % 100 or qty % 1 or qty < 0 or len(result) != i - 1:
            raise ValueError("invalid depth")
        result.append(dict(price=px / 10000, shares=int(qty)))
    return result


def snapshots(path, date, code):
    table = pq.read_table(path).sort_by("time")
    seen = set()
    result = []
    for time, index in groupby(range(len(table)), table["time"].to_pylist().__getitem__):
        hh, rest = divmod(int(time), 10000000)
        mm, offset = divmod(rest, 100000)
        if not offset or mm >= 60 or offset >= 60000:
            continue
        minute = hh * 60 + mm + 1
        if minute in seen or not (571 <= minute <= 690 or 781 <= minute <= 896):
            continue
        seen.add(minute)
        indices = list(index)
        if len(indices) != 1:
            continue
        row = table.slice(indices[0], 1).to_pylist()[0]
        if row["wind_code"] != code or str(row["date"]) != date.replace("-", ""):
            raise ValueError(f"symbol/date mismatch {path}")
        if any(not row[k] or row[k] % 100 for k in ("price", "prev_close")):
            continue
        try:
            book = dict(bids=levels(row, "bid"), asks=levels(row, "ask"))
        except ValueError:
            continue
        result.append(dict(code=code, price=row["price"]/10000, prev_close=row["prev_close"]/10000,
                           volume_shares=row["cum_volume"], order_book=book,
                           quote_time=f"{date}T{hh:02}:{mm:02}:{offset//1000:02}.{offset%1000:03}+08:00"))
    return result


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--origin", required=True)
    args = cli.parse_args()
    out = args.output.resolve()
    if out.exists() or not args.origin.strip():
        raise ValueError("use a new output directory and provide the data source")
    stage = Path(tempfile.mkdtemp(prefix=".books-", dir=out.parent))
    days = {}
    total = 0
    for date, files in groupby(sorted(args.source.resolve(strict=True).glob("*.parquet")), lambda p: p.name[:10]):
        datetime.date.fromisoformat(date)
        rows = []
        for path in files:
            if not re.fullmatch(r"\d{4}-\d\d-\d\d\.\d{6}\.(SH|SZ|BJ)\.parquet", path.name):
                raise ValueError(path)
            rows.extend(snapshots(path, date, path.name[11:-8]))
        data = gzip.compress(json.dumps(rows, allow_nan=False, separators=(",", ":")).encode(), compresslevel=2, mtime=0)
        (stage / (date + ".json.gz")).write_bytes(data)
        days[date] = hashlib.sha256(data).hexdigest()
        total += len(rows)
    if not total:
        raise ValueError("no usable data")
    (stage / "manifest.json").write_text(json.dumps(dict(version=1, source=args.origin, days=days), indent=2))
    stage.rename(out)
    print(out, len(days), total)


if __name__ == "__main__":
    main()
