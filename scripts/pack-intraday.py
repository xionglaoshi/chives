"""Build local research tapes from unadjusted, end-stamped one-minute bars. No network."""

import argparse
import datetime
import fcntl
import gzip
import hashlib
import json
import pathlib
import tempfile
import duckdb
import numpy as np


def digest(b):
    return hashlib.sha256(b).hexdigest()


def save(path, day, values):
    header = json.dumps(day, allow_nan=False, separators=(",", ":")).encode()
    body = header + b"\n" + values.tobytes()
    data = gzip.compress(body, compresslevel=1, mtime=0)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as fp:
        fp.write(data)
    tmp = pathlib.Path(fp.name)
    if gzip.decompress(tmp.read_bytes()) != body:
        raise ValueError("minute tape readback failed")
    tmp.replace(path)
    return digest(data)


def pack(raw, reference, directory, checksum, estimated_from):
    with raw.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != checksum:
            raise ValueError("unexpected archive digest")
    directory.mkdir(parents=True, exist_ok=True)
    c = duckdb.connect(
        config={
            "threads": 3,
            "memory_limit": "1500MB",
            "max_temp_directory_size": "2GB",
        }
    )
    start, end = c.execute(
        "select min(date),max(date) from read_parquet(?)", [str(raw)]
    ).fetchone()
    if str(start)[:7] != str(end)[:7]:
        raise ValueError("use one calendar month per batch")
    c.execute(
        "create table r as select * from read_parquet(?) where d between ? and ?",
        [str(reference), start, end],
    )
    c.execute(
        """create table b as select date d, stock_code code,
        (hour(datetime)*60+minute(datetime))::smallint t, open o,high h,low l,close p,
        volume::bigint v, amount a from read_parquet(?)
        where (stock_code like '60%' and exchange='SH') or (stock_code like '00%' and exchange='SZ')""",
        [str(raw)],
    )
    market = {}
    for d, t, gain, n in c.execute("""select d,t,round(avg(p/prev-1)*100,6),count(*)
            from b join r using(d,code) where prev>0 and p>0 and not st
            group by d,t order by d,t""").fetchall():
        market.setdefault(d, []).append([t, gain, n])
    if not market:
        raise ValueError("no benchmark overlap")
    dates = c.execute("select distinct d from r order by d").fetchall()
    receipts = []
    for (d,) in dates:
        if d not in market:
            raise ValueError(f"no minute data {d}")
        date = d.isoformat()
        stats = c.execute(
            """select count(*),countif(hit_age<=20),countif(sealed_age<=20),
            countif(prior<20 or prev is null or uncertain or unsure>0 or nv<5 or floating is null or total is null)
            from r where d=?""",
            [d],
        ).fetchone()
        refs = c.execute(
            """select code,prev,up,lo,total,floating,adv,sealed_age,hit_age,
            (prior=20 and not st and not uncertain and unsure=0 and nv=5 and floating>0 and total>0 and prev>0 and up>0 and lo>0),px,v
            from r where d=? and hit_age<=25 order by code""",
            [d],
        ).fetchall()
        bars = c.execute(
            """select b.code::int id,t,o,h,l,p,b.v,a from b join r using(d,code)
                where d=? and hit_age<=25 order by code,t""",
            [d],
        ).fetchnumpy()
        ids = bars["id"]
        if len(ids) == 0:
            raise ValueError(f"empty tape {d}")
        unique, offsets, counts = np.unique(ids, return_index=True, return_counts=True)
        slices = dict(zip(unique, zip(offsets.tolist(), counts.tolist())))
        values = np.empty((len(ids), 8), dtype="<u4")
        for i, key in enumerate(["t", "o", "h", "l", "p", "v"]):
            v = np.rint(np.asarray(bars[key], dtype=float) * (100 if 0 < i < 5 else 1))
            if np.any(v < 0) or np.any(v > 2**32 - 1) or not np.isfinite(v).all():
                raise ValueError(f"invalid {key} {d}")
            values[:, i] = v
        values.view("<f8")[:, 3] = bars["a"]
        minute = values[:, 0]
        regular = ((minute > 570) & (minute <= 690)) | (
            (minute > 780) & (minute <= 897)
        )
        stocks = []
        audit = {"missing": 0, "sparse": 0, "price": 0, "volume": 0, "empty": 0}
        for (
            code,
            prev,
            up,
            lo,
            total,
            floating,
            adv,
            age,
            hit,
            ok,
            close,
            volume,
        ) in refs:
            off, n = slices.get(int(code), (0, 0))
            if not n:
                audit["missing" if volume else "empty"] += 1
            else:
                if regular[off : off + n].sum() < 237:
                    audit["sparse"] += 1
                if close and abs(values[off + n - 1, 4] / 100 - close) > 0.005:
                    audit["price"] += 1
                if volume and abs(int(values[off : off + n, 5].sum()) - volume) > max(
                    100, volume * 0.01
                ):
                    audit["volume"] += 1
            stocks.append(
                dict(
                    code=code + (".SH" if code.startswith("60") else ".SZ"),
                    prev=prev,
                    up=up,
                    lo=lo,
                    total=total,
                    floating=floating,
                    adv=adv,
                    age=age,
                    hit=hit,
                    eligible=bool(ok),
                    off=off,
                    count=n,
                    mark=close,
                )
            )
        traded = values[:, 5] > 0
        proxy = (
            np.abs(values.view("<f8")[:, 3] - values[:, 4] / 100 * values[:, 5]) < 0.001
        )
        estimated = (
            date >= estimated_from
            or not traded.any()
            or float(proxy[traded].mean()) >= 0.99
        )
        info = dict(
            schema=1,
            date=date,
            source=checksum,
            estimated=estimated,
            universe=stats[0],
            touched=stats[1],
            sealed=stats[2],
            uncertain=stats[3],
            market=market[d],
            stocks=stocks,
            audit=audit,
        )
        sha = save(directory / (date + ".bin.gz"), info, values)
        receipts.append(
            dict(
                date=date,
                sha=sha,
                estimated=estimated,
                rows=len(ids),
                stocks=len(stocks),
                audit=audit,
            )
        )
    c.close()
    receipt = directory / (str(start)[:7] + ".json")
    tmp = receipt.with_suffix(".part")
    tmp.write_text(json.dumps(dict(source=checksum, days=receipts), indent=2))
    tmp.replace(receipt)
    print(
        start,
        end,
        len(receipts),
        sum(r["rows"] for r in receipts),
        receipts[-1]["audit"],
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("raw", type=pathlib.Path)
    parser.add_argument("reference", type=pathlib.Path)
    parser.add_argument("directory", type=pathlib.Path)
    parser.add_argument("checksum")
    parser.add_argument(
        "--estimated-from", type=datetime.date.fromisoformat, required=True
    )
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    with (args.directory / ".pack.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        pack(
            args.raw,
            args.reference,
            args.directory,
            args.checksum,
            args.estimated_from.isoformat(),
        )
