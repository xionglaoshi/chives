"""Compare two local source checkouts on identical market bars. Test accounts only."""
import argparse
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import urllib.request

ROOT=Path(__file__).resolve().parents[1]
NAMES={"600036.SH":"招商银行","000001.SZ":"平安银行","600519.SH":"贵州茅台"}

def prices():
    port=json.loads((ROOT/"runtime/instance.json").read_bytes())["gateway"]
    assert type(port) is int and 1024<port<65536
    local=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    rows={}
    for code,name in NAMES.items():
        args=dict(code=code,interval="1d",adjust="none",start="2025-03-31",end="2025-04-10",limit=10)
        req=urllib.request.Request(f"http://127.0.0.1:{port}/v1/call",json.dumps(dict(tool="market_bars",args=args)).encode(),
                                   {"Content-Type":"application/json"})
        with local.open(req,timeout=25) as reply:
            result=json.load(reply)
        assert result["status"]=="ok" and not result.get("stale") and result["data"]["code"]==code
        bars=result["data"]["bars"]
        assert len(bars)==8 and all(min(b[k] for k in ("open","close","volume_shares"))>0 for b in bars)
        rows[code]=dict(name=name,bars=bars,query=args,source="local market_bars",provider=result.get("source"),asOf=result.get("as_of"))
    return rows

def run(root,rows):
    script=(ROOT/"tests/ledger-replay.mjs").read_text(encoding="utf8")
    with tempfile.TemporaryDirectory(prefix="账本核对 ") as tmp:
        result=subprocess.run(["node","--import","tsx","--input-type=module","-e",script,tmp],
            input=json.dumps(rows),cwd=root/"apps/server",capture_output=True,encoding="utf8",timeout=90)
        if result.returncode:
            raise RuntimeError(result.stderr[-1600:])
        return json.loads(result.stdout)

def reconcile(book,rows):
    amount=lambda value:Decimal(str(value))
    cent=lambda value:value.quantize(Decimal("0.01"),rounding=ROUND_HALF_UP)
    cash=amount(1000000)
    positions={}
    total_fees=Decimal(0)
    for point in book["curve"]:
        day=point["date"]
        quotes={code:next(b for b in info["bars"] if b["time"]==day) for code,info in rows.items()}
        for t in reversed(book["trades"]):
            if t["date"]!=day:
                continue
            code,shares=t["code"],t["shares"]
            assert t["price"]==quotes[code]["open"] and t["signal"]<day
            gross=amount(t["price"])*shares
            selling=t["side"]=="卖出"
            fee=max(Decimal(5),cent(gross*Decimal("0.00025")))+cent(gross*Decimal("0.00001"))
            if selling:
                fee+=cent(gross*Decimal("0.0005"))
                assert positions.pop(code)==shares
            else:
                assert code not in positions and gross+fee<=book["budget"]
                positions[code]=shares
            assert fee==amount(t["cost"]),(code,day,fee,t)
            total_fees+=fee
            cash+=(gross if selling else -gross)-fee
        end=next(s for s in book["states"] if s["date"]==day and s["time"]=="15:30")
        assert cash==amount(end["cash"])
        assert positions=={p["code"]:p["shares"] for p in end["positions"]}
        equity=cash+sum(shares*amount(quotes[code]["close"]) for code,shares in positions.items())
        assert equity==amount(point["equity"])==amount(end["equity"])
    assert not positions
    return dict(budget=book["budget"],fees=str(total_fees),finalCash=str(cash))

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--reference",required=True,type=Path,help="Trusted source checkout, only needed for parity testing")
    parser.add_argument("--output",required=True,type=Path,help="New directory outside both checkouts")
    args=parser.parse_args()
    old=args.reference.resolve(strict=True)
    out=args.output.resolve()
    assert old!=ROOT and all(not out.is_relative_to(p) for p in (ROOT,old))
    def git(*args):
        return subprocess.check_output(["git","-C",old,*args],text=True).strip()
    assert not git("status","--porcelain")
    commit=git("rev-parse","HEAD")
    rows=prices()
    out.mkdir()
    def record(name,data):
        raw=json.dumps(data,indent=2,ensure_ascii=False,sort_keys=True).encode()
        (out/name).write_bytes(raw)
        return hashlib.sha256(raw).hexdigest()
    digest=record("bars.json",rows)
    prior=run(old,rows)
    assert run(old,dict(reversed(list(rows.items()))))==prior
    record("reference.json",prior)
    current=run(ROOT,rows)
    assert run(ROOT,dict(reversed(list(rows.items()))))==current
    record("candidate.json",current)
    assert not git("status","--porcelain") and commit==git("rev-parse","HEAD")
    assert len(prior)==len(current)==2
    accounting=[]
    for baseline,actual in zip(prior,current):
        assert baseline==actual,"Inspect reference.json and candidate.json for differences"
        accounting.append(reconcile(actual,rows))
        print(actual["budget"],len(actual["trades"]),"fills",len(actual["curve"]),"closes",actual["curve"][-1])
    record("result.json",dict(reference=commit,marketBars=digest,matching=True,accounting=accounting,
        method="Daily unadjusted bars, synthetic signal, opening depth and timestamps, no live orders"))
    print("PASS",commit,digest)

if __name__=="__main__":
    if not __debug__:raise SystemExit("Run without -O")
    main()
