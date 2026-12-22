"""Measure anonymous ranking reads in a temporary market only."""
from pathlib import Path
from statistics import median
import tempfile
import time
from server import Market, digest
from test_hub import sample

with tempfile.TemporaryDirectory() as folder:
    market=Market(Path(folder)/"benchmark.sqlite")
    for i in range(100):
        key,recovery,event=sample(i)
        market.write("/v1/devices","Bearer "+key,dict(uid=event["uid"],recoveryHash=digest(recovery)))
        state=event["state"]
        state["trades"]=[dict(state["trades"][0],shares=j+1) for j in range(3000)]
        market.write("/v1/events","Bearer "+key,event)
    times=[]
    for _ in range(7):
        start=time.perf_counter()
        result=market.read("/v1/rankings",{})
        times.append((time.perf_counter()-start)*1000)
        assert len(result["bots"])==100 and result["cursor"]==100
        assert all(r["return5Rank"]==r["hitsRank"]==r["hits"]==1 for r in result["bots"])
    print("100 bots x 3000 trades, median ms",round(median(times),3))
