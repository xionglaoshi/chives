"""Mixed HTTP workload on a temporary loopback hub. No configurable remote target."""
import json
import multiprocessing as mp
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
from urllib.request import Request, ProxyHandler, build_opener

from server import Server, digest
from test_hub import sample


def serve(pipe, folder, clients, depth):
    import resource
    with Server(0, Path(folder)/'mixed.sqlite') as hub:
        for key, recovery, event in clients:
            auth = 'Bearer '+key
            hub.market.write('/v1/devices', auth, dict(uid=event['uid'], recoveryHash=digest(recovery)))
            state = event['state']
            state['trades'] = [dict(state['trades'][0], shares=i+1) for i in range(depth)]
            hub.market.write('/v1/events', auth, event)
        thread = threading.Thread(target=hub.serve_forever, daemon=True)
        thread.start()
        cpu = time.process_time()
        pipe.send(hub.server_port)
        pipe.recv()
        elapsed = time.process_time()-cpu
        hub.shutdown()
        thread.join()
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        pipe.send(dict(cpu_seconds=round(elapsed,3), peak_MiB=round(peak/(1048576 if sys.platform=='darwin' else 1024),1)))


def summary(times):
    ordered=sorted(times)
    return {key:round(ordered[i]*1000,1) for key,i in
            [('median_ms',len(times)//2),('p95_ms',(len(times)*95+99)//100-1),('max_ms',-1)]}


def main():
    depth=3000
    clients=[sample(i) for i in range(100)]
    ctx=mp.get_context('spawn')
    with tempfile.TemporaryDirectory() as folder:
        parent,child=ctx.Pipe()
        proc=ctx.Process(target=serve,args=(child,folder,clients,depth))
        proc.start()
        child.close()
        try:
            assert parent.poll(90)
            url='http://127.0.0.1:'+str(parent.recv())
            gate=threading.Barrier(108,timeout=30)
            def send(i):
                local=build_opener(ProxyHandler({}))
                key,_,event=clients[i]
                event.pop('package')
                event.update(seq=2,tradeBase=depth,stamp='2025-04-10T01:31:00Z')
                state=event['state']
                state['trades'][0].update(shares=depth+1,date='2025-04-10')
                req=Request(url+'/v1/events',data=json.dumps(event).encode(),
                            headers={'Content-Type':'application/json','Authorization':'Bearer '+key})
                gate.wait()
                start=time.monotonic()
                with local.open(req,timeout=15) as res:
                    first=json.load(res)
                duration=time.monotonic()-start
                assert first['ack']==2 and not first['duplicate']
                if i%10==0:
                    with local.open(req,timeout=15) as res:
                        assert json.load(res)==dict(first,duplicate=True)
                return duration
            def read():
                local=build_opener(ProxyHandler({}))
                gate.wait()
                durations=[]
                for path in ['/v1/rankings','/v1/bots']*3:
                    start=time.monotonic()
                    with local.open(url+path,timeout=15) as res:
                        data=json.load(res)
                    durations.append(time.monotonic()-start)
                    assert len({b['uid'] for b in data['bots']})==100
                    assert sum(b['fills'] for b in data['bots'])==depth*100+data['cursor']-100
                    if path.endswith('rankings'):
                        assert all(b['hitsRank']==b['return5Rank']==1 for b in data['bots'])
                return durations
            with ThreadPoolExecutor(max_workers=108) as pool:
                writes=[pool.submit(send,i) for i in range(100)]
                reads=[pool.submit(read) for _ in range(8)]
                write_times=[future.result() for future in writes]
                read_times=[v for future in reads for v in future.result()]
            parent.send('stop')
            resource_usage=parent.recv()
            proc.join(10)
            assert proc.exitcode==0
            path=Path(folder)/'mixed.sqlite'
            db=sqlite3.connect(path)
            try:
                assert db.execute('SELECT count(*),max(cursor) FROM events').fetchone()==(200,200)
                assert db.execute("SELECT count(*) FROM bots WHERE seq=2 AND json_array_length(state,'$.trades')=3001").fetchone()==(100,)
                assert db.execute('PRAGMA quick_check').fetchone()==('ok',)
            finally:
                db.close()
            print(json.dumps(dict(writes=summary(write_times),reads=summary(read_times),
                over_client_timeout=sum(t>=9 for t in write_times),db_MiB=round(path.stat().st_size/1048576,1),**resource_usage)))
        finally:
            if proc.is_alive():
                proc.terminate()
                proc.join(10)


if __name__=='__main__':
    if not __debug__ or sys.platform not in ('darwin','linux'):
        raise SystemExit('Requires macOS or Linux and assertions enabled')
    main()
