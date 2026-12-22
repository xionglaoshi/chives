"""Measure detail reads against a disposable long-lived public history."""
from contextlib import closing
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter
from server import Market, digest, encode
from test_hub import sample

def benchmark():
    with TemporaryDirectory() as tmp:
        path=Path(tmp)/'market.sqlite'
        market=Market(path)
        key,recovery,event=sample(1)
        uid,bot=event['uid'],event['bot']
        market.write('/v1/devices','Bearer '+key,dict(uid=uid,recoveryHash=digest(recovery)))
        market.write('/v1/events','Bearer '+key,event)
        # Repeated observations, one strategy. Only the detail read is timed.
        with closing(market.open()) as c,c:
            payload=encode(event['state'])
            c.executemany('INSERT INTO events(uid,bot,seq,digest,stamp,received,payload) VALUES(?,?,?,?,?,?,?)',
                          ((uid,bot,i,digest(str(i)),event['stamp'],event['stamp'],payload)
                           for i in range(2,12001)))
        timings=[]
        for _ in range(21):
            start=perf_counter()
            data=market.read('/v1/bots/'+uid+'/'+bot,{})
            timings.append((perf_counter()-start)*1000)
            assert len(data['versions'])==1 and data['versions'][0]['seq']==1
        print('12000 events, 1 version, 21 local reads, median %.3f ms, p95 %.3f ms'%(
            median(timings),sorted(timings)[19]))

if __name__=='__main__':
    benchmark()
