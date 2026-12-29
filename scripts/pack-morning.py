"""Build private reference shards. No score, chosen symbol, trade or outcome is accepted."""
import argparse
import gzip
import hashlib
import json
import os
import tempfile
from pathlib import Path

import duckdb

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("prepared", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--window", required=True, type=int)
args = parser.parse_args()
src = args.prepared.resolve(strict=True)
args.output = args.output.resolve()
os.chdir(src)
index = json.loads(Path("index.json").read_text())
j = args.window
span = index["ranges"][j]
out = args.output.resolve() / span["from"]
if out.exists():
    raise FileExistsError(out)
out.parent.mkdir(parents=True, exist_ok=True)
stage = Path(tempfile.mkdtemp(prefix=".build-", dir=out.parent))
models = json.loads(Path(f"training{j}.json").read_text())
db = duckdb.connect(config={"threads": 2, "memory_limit": "850MB", "temp_directory": str(stage / "work")})
ref = db.sql(f"""select r.i, r.c, r.vy, r.firsttouch, r.breaks, r.lockbars,
    r.prevsealed::integer,r.yseal::integer,r.r1,r.r5,r.r20,r.sig20,r.to1,h.h20,h.s20,h.s5
    from 'reference.parquet' r join 'history{j}.parquet' h using(c,i) order by 1,2""").to_arrow_reader(8192)
pc = db.cursor()
peers = pc.sql("""select i,c,m5,market,ym,yp,peerret,peerpos,peerup,peerhit
    from read_parquet('allpeers*.parquet') order by i,c,m5""").to_arrow_reader(16384)


def grouped(batches):
    import itertools
    rows = (row for batch in batches for row in zip(*(a.to_pylist() for a in batch.columns)))
    yield from itertools.groupby(rows, key=lambda v: v[0])


def by_day(stream):
    current = next(stream, None)
    for i in range(len(index["stamp"])):
        if current and current[0] == i:
            yield list(current[1])
            current = next(stream, None)
        else:
            yield []


manifest = {}
for i, (item, refs, all_peers) in enumerate(zip(index["stamp"], by_day(grouped(ref)), by_day(grouped(peers)))):
    day = item["date"]
    if not span["from"] <= day <= span["through"]:
        continue
    model = next((m for m in reversed(models) if m["firstSignal"] <= day), None)
    targets = {f"{code:06d}": vals for _, code, *vals in refs}
    frames = {}
    for _, code, m, *values in all_peers:
        bucket = frames.setdefault(str(m+570), {})
        k = f"{code:06d}"
        if k in bucket or k not in targets:
            raise ValueError((day, k, m))
        bucket[k] = values
    prev = index["stamp"][i-1]["date"] if day != span["from"] else None
    payload = dict(schema=1, date=day, prior=prev, marketSha=item["sha"], indexSha=item["index"],
                   model=model, stocks=targets, frames=frames)
    raw = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode()
    data = gzip.compress(raw, compresslevel=2, mtime=0)
    (stage / (day + ".json.gz")).write_bytes(data)
    manifest[day] = hashlib.sha256(data).hexdigest()
if len(manifest) != span["days"]:
    raise ValueError("incomplete manifest")
db.close()
(stage / "manifest.json").write_text(json.dumps(manifest, indent=2))
stage.rename(out)
print(out, len(manifest), flush=True)
