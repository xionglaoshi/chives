import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd
import chives_factors as cf
from research_cache import aligned, context, generation, indicators, partitioned_frame


class Factors(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    @unittest.skipIf(cf.fcntl is None, "requires POSIX cache locking")
    def test_concurrent_cold_bots_share_download_and_repair(self):
        import hashlib, time
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        calls=[]
        month="2026-12"
        cache=self.root/"factors"
        data=cf.compute(np.arange(1.,125.)[None,:]).tobytes()
        manifest=json.dumps(dict(schema=cf.SCHEMA,months={month:dict(
            bytes=len(data),sha256=hashlib.sha256(data).hexdigest())})).encode()
        def get(name,limit):
            calls.append(name)
            time.sleep(.03)
            return manifest if name=="index.json" else data
        start=Barrier(4)
        def run(_):
            start.wait()
            return cf.fetch([month],cache)
        with patch.object(cf,"download",side_effect=get), ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(sum(pool.map(run,range(4))),len(data))
            self.assertEqual(calls,["index.json",month+".bin"])
            (cache/"index.json").write_bytes(b"broken")
            self.assertEqual(sum(pool.map(run,range(4))),0)
            self.assertEqual(calls,["index.json",month+".bin","index.json"])
            (cache/(month+".bin")).write_bytes(b"bad")
            self.assertEqual(sum(pool.map(run,range(4))),len(data))
            self.assertEqual(len(calls),4)

    def test_offline_factors_do_not_retry_per_day(self):
        cache=self.root/"offline-test"
        with patch.dict(cf.os.environ,CHIVES_FACTORS="on"),patch.object(cf,"download",side_effect=TimeoutError()) as get:
            for day in ["2026-12-23","2026-12-24"]:
                self.assertIsNone(cf.scanner_factors(day,np.arange(1.,125.)[None,:],cache))
            self.assertEqual(get.call_count,1)

    def test_optimisation_missing_month_and_lagged_refresh(self):
        import hashlib, os, time
        cache=self.root/"optimise"
        days=["2026-12-31","2027-01-04"]
        blob=cf.compute(np.arange(1.,125.)[None,:]).tobytes()
        item=dict(bytes=len(blob),sha256=hashlib.sha256(blob).hexdigest())
        manifest=dict(schema=cf.SCHEMA,through=days[0],months={"2026-12":item})
        calls=[]
        def get(name,limit):
            calls.append(name)
            return json.dumps(manifest).encode() if name=="index.json" else blob
        with patch.object(cf,"download",side_effect=get),patch.dict(os.environ,CHIVES_FACTORS="on"):
            self.assertFalse(cf.TrendLibrary(days,cache).months)
            self.assertEqual(calls,[])
            cf.TrendLibrary(days,cache,online=True)
            cf.TrendLibrary(days,cache,online=True)
            self.assertEqual(calls,["index.json","2026-12.bin"])
            manifest["through"]=days[1]
            manifest["months"]["2027-01"]=item
            os.utime(cache/"index.json",(time.time()-910,)*2)
            lib=cf.TrendLibrary(days,cache,online=True)
            self.assertEqual(set(lib.months),{"2026-12","2027-01"})
            self.assertEqual(calls,["index.json","2026-12.bin","index.json","2027-01.bin"])
            with patch.dict(os.environ,CHIVES_FACTORS="offline"):
                self.assertEqual(set(cf.TrendLibrary(days,cache,online=True).months),set(lib.months))
            self.assertEqual(len(calls),4)

    def test_window_and_future(self):
        data = np.arange(300., 46., -1)
        before = cf.compute(data[-125:-1][None,:])
        data[-1] *= 100
        after = cf.compute(data[-125:-1][None,:])
        np.testing.assert_array_equal(before, after)
        self.assertEqual(int(before['signals'][0]),1)
        self.assertFalse(cf.lookup(before, data[-124:][None,:])[0][0])

    def test_partition_download_and_repair(self):
        path = self.root/'daily.sqlite'
        dates = pd.bdate_range('2023-01-01', periods=150).strftime('%Y-%m-%d').tolist()
        with sqlite3.connect(path) as db:
            db.execute('CREATE TABLE calendar(date)')
            db.executemany('INSERT INTO calendar VALUES (?)', [(d,) for d in dates])
            db.execute('CREATE TABLE bars(code,date,open,high,low,close,adj_factor,volume,amount)')
            db.executemany("INSERT INTO bars VALUES ('example',?,10,300,1,?,1,40,100)",
                           [(d,i+1) for i,d in enumerate(dates)])
        root=self.root/'public'
        out=cf.build(path,root,dates[123],dates[-1])
        self.assertNotIn('example',json.dumps(out))
        cache=self.root/'cache'
        month=dates[-1][:7]
        with patch.object(cf,'download',side_effect=lambda name,limit:(root/name).read_bytes()) as get:
            self.assertGreater(cf.fetch([month],cache),0)
            self.assertEqual(cf.fetch([month],cache),0)
            self.assertEqual(get.call_count,2)
            target=cache/(month+'.bin')
            target.write_bytes(b'corrupt')
            with self.assertRaises(ValueError):
                cf.pack(month,cache)
            self.assertGreater(cf.fetch([month],cache),0)
            self.assertTrue(cf.lookup(cf.pack(month,cache), np.arange(27.,151.)[None,:])[0][0])

    def test_optimiser_shared_and_missing_months(self):
        dates = pd.bdate_range('2024-01-01',periods=200).strftime('%Y-%m-%d').tolist()
        close = np.arange(220.,20.,-1)
        ma = pd.Series(close).rolling(120).mean()
        expected = (pd.Series(close)<ma).rolling(5).sum().eq(5).to_numpy()
        lib = cf.TrendLibrary(dates,self.root)
        local,hits = lib.below(dates,close,ma)
        self.assertEqual(hits,0)
        np.testing.assert_array_equal(local,expected)
        records = np.sort(cf.compute(np.lib.stride_tricks.sliding_window_view(close,124)))
        lib.months[dates[-1][:7]] = (records['key'],records['signals'])
        mixed,hits = lib.below(dates,close,ma)
        self.assertGreater(hits,0)
        np.testing.assert_array_equal(mixed,expected)

    def test_shared_local_identical_and_stale(self):
        rng=np.random.default_rng(12)
        c=rng.uniform(1,25,(7,253))
        hit=cf.compute(c[:5,-124:])
        shared=cf.lookup(np.sort(hit),c[:,-124:])
        raw=indicators('2026-01-05',c,c+1,c-1,c,None,None)
        used=indicators('2026-01-05',c,c+1,c-1,c,shared,self.root)
        for k in raw:
            np.testing.assert_array_equal(raw[k],used[k])
        def unnecessary():
            self.fail("warm cache must not query the factor server or hash windows")
        hot=indicators('2026-01-05',c,c+1,c-1,c,unnecessary,self.root)
        for k in raw:
            np.testing.assert_array_equal(raw[k],hot[k])
        c[0,-1]+=1
        other=indicators('2026-01-05',c,c+1,c-1,c,None,self.root)
        self.assertNotEqual(other['ma20'][0],used['ma20'][0])

    def test_research_context_and_membership(self):
        c=np.arange(100.).reshape(50,2)+10
        a=dict(close=c,ma20=c-1,ma60=c-2)
        elig=c>0
        one=context(a,elig,self.root)
        two=context(a,elig,self.root)
        np.testing.assert_array_equal(one['vol'],two['vol'])
        self.assertTrue(context(a,~elig,self.root)['slow'].max()==0)

    def test_sql_cutoff_listing_and_revision(self):
        path=self.root/'bars.sqlite'
        with sqlite3.connect(path) as db:
            db.execute('create table bars(code,date,open,high,low,close,volume,amount,adj_factor)')
            db.execute('create temp table listed_securities(code,list_date)')
            db.execute("insert into listed_securities values ('A','2025-01-10')")
            db.executemany("insert into bars values ('A',?,2,4,1,2,100,400,1)",
                           [(d,) for d in ('2025-01-09','2025-01-10','2025-02-01','2025-02-03')])
            db.commit()
            def read():
                return partitioned_frame(db,path,'2025-01-01','2025-02-01',generation(path),self.root)
            self.assertEqual(read().date.tolist(),['2025-01-10','2025-02-01'])
            db.execute("update bars set close=3 where date='2025-01-10'")
            db.commit()
            frame=read()
            self.assertEqual(frame.close.tolist(),[3,2])
            _,arrays=aligned(frame,pd.Index(['A']))
            self.assertEqual(arrays[0][0,-2:].tolist(),[3,2])


if __name__=='__main__':
    unittest.main()
