"""Read distinct 100k ledgers over loopback. Measure server RSS without client or fixture memory."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import build_opener, ProxyHandler
import json
import subprocess
import sys
import threading
import time

from server import Market, Server, digest, encode
from test_hub import sample


def serve(path):
    import resource
    with Server(0,Path(path)) as hub:
        worker=threading.Thread(target=hub.serve_forever,daemon=True)
        worker.start()
        print(hub.server_port,flush=True)
        sys.stdin.readline()
        hub.shutdown()
        worker.join()
        rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        print(round(rss/(1024**2 if sys.platform=="darwin" else 1024),1),flush=True)


def benchmark(count):
    with TemporaryDirectory() as folder:
        path=Path(folder)/"temporary.sqlite"
        market=Market(path)
        targets=[]
        for i in range(count):
            key,recovery,event=sample(i+1)
            auth="Bearer "+key
            market.write("/v1/devices",auth,dict(uid=event["uid"],recoveryHash=digest(recovery)))
            event["state"]["trades"]=[]
            event["tradeRows"]=[["TEST","样例",n+1,10+i,0,"2025-03-31","09:31:00","买入"] for n in range(100000)]
            market.write("/v1/events",auth,event)
            route="/v1/bots/"+event["uid"]+"/"+event["bot"]
            del event
            expected=encode(market.read(route,{})).encode()
            targets.append((route,sha256(expected).digest(),len(expected)))
            del expected
        with subprocess.Popen([sys.executable,"-B",__file__,"serve",str(path)],
                stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as child:
            try:
                url="http://127.0.0.1:"+str(int(child.stdout.readline()))
                barrier=threading.Barrier(count,timeout=10)
                def request(target):
                    route,expected,size=target
                    local=build_opener(ProxyHandler({}))
                    barrier.wait()
                    start=time.perf_counter()
                    with local.open(url+route,timeout=15) as r:
                        assert int(r.headers["Content-Length"])==size
                        checksum=sha256()
                        while block:=r.read(65536):
                            checksum.update(block)
                        assert checksum.digest()==expected
                    return round(time.perf_counter()-start,3)
                with ThreadPoolExecutor(count) as pool:
                    times=list(pool.map(request,targets))
                with build_opener(ProxyHandler({})).open(url+"/v1/bots",timeout=5) as r:
                    assert len(json.load(r)["bots"])==count
                child.stdin.write("done\n")
                child.stdin.flush()
                print("ledgers",count,"seconds",times,"peak MiB",float(child.stdout.readline()))
                assert child.wait(timeout=10)==0
            finally:
                if child.poll() is None:
                    child.terminate()


if __name__=="__main__":
    if sys.argv[1:2]==["serve"]:
        serve(sys.argv[2])
    else:
        benchmark(int(sys.argv[1]) if len(sys.argv)>1 else 6)
