import tempfile
import unittest
from pathlib import Path
import numpy as np
from fund_lab_execution import observed, window_fill, SCENARIOS


class Execution(unittest.TestCase):
    def test_window_size_clips_to_band_and_rounds_fees_in_cents(self):
        from fund_history import window_buy_size as size
        code = "600000.SH"
        self.assertEqual(size(code,20754018.65,1330.03,1330.05,1e9),15600)
        self.assertEqual(size(code,1025.01,10,11,1e6),100)
        self.assertEqual(size(code,1025,10,11,1e6),0)
        self.assertEqual(size(code,1006.01,10,10.02,1e6),100)
        self.assertEqual(size(code,2000,10,11,1019.99),0)
        self.assertEqual(size("688000.SH",2045.02,10,11,1e6),200)
        self.assertEqual(size("688000.SH",2045.01,10,11,1e6),0)

    def test_calibration_is_not_retroactive(self):
        for day,slip in [("2026-12-24",5),("2026-12-25",14)]:
            for sell in [True,False]:
                self.assertEqual(window_fill(100,100000,100,sell,100,"standard",day),
                                 (100+(-1 if sell else 1)*slip/100,"vwap"))

    def test_cost_and_cap(self):
        for name,(bps,cap) in SCENARIOS.items():
            n=cap*10
            self.assertEqual(window_fill(100,100000,100,False,n,name),(100+bps/100,"vwap"))
            self.assertEqual(window_fill(100,100000,100,True,n,name),(100-bps/100,"vwap"))
            self.assertEqual(window_fill(100,100000,100,True,n+1,name),(None,"thinBar"))

    def test_protection(self):
        self.assertEqual(window_fill(10.2,100000,10,False,100,"standard"),(None,"protection"))
        self.assertEqual(window_fill(9.8,100000,10,True,100,"standard"),(None,"protection"))

    def test_depth_evidence_boundaries(self):
        import gzip,json
        code="000001.SZ"
        day="2026-12-24"
        panel=([day],[code],None,None,{"open":np.array([[10.]])})
        def at(time):return day+" "+time+"+08:00"
        base=dict(symbol=code,available_at=at("09:32:00"),source_event_time=at("09:31:00"),
                  bid_price_1=9.99,bid_volume_1=100,bid_price_2=9.98,bid_volume_2=200,
                  ask_price_1=10,ask_volume_1=100,ask_price_2=10.01,ask_volume_2=200)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for name in ["minute","depth"]:(root/name).mkdir()
            minute=dict(symbol="000001",exchange="SZ",timestamp=day+" 09:30:00",open=10,volume=500)
            (root/"minute"/(code+".gz")).write_bytes(gzip.compress(json.dumps([0,0,[minute]]).encode()))
            def scan(*rows):
                (root/"depth"/(code+".gz")).write_bytes(gzip.compress(json.dumps([0,rows]).encode()))
                return observed(panel,root,"depth")
            self.assertEqual(scan(base)(0,0,False,200,10),(10.005,"depth"))
            self.assertEqual(scan(base)(0,0,True,200,10),(9.985,"depth"))
            self.assertEqual(scan(base|dict(ask_price_2=10.21))(0,0,False,200,10),(None,"thinBook"))
            stress=scan(base|dict(ask_volume_1=500))
            self.assertEqual(stress.depth_source["sessions"],1)
            self.assertEqual(stress.depth_coverage(day,day),stress.depth_source)
            self.assertEqual(stress.depth_coverage("2026-12-25","2026-12-31")["sessions"],0)
            self.assertEqual(stress.depth_source["observations"],1)
            self.assertEqual(stress.depth_source,scan(base|dict(ask_volume_1=500)).depth_source)
            self.assertNotEqual(stress.depth_source["sha256"],scan(base).depth_source["sha256"])
            self.assertEqual([stress.depth_match(0,0,False,500,0,10000,900,1100,name)[2]
                              for name in ("standard","moderate","conservative","severe")],[500,300,200,100])
            limited=scan(base|dict(ask_price_2=10.21))
            self.assertEqual(limited.depth_match(0,0,False,200,0,3000,900,1100),(10,"depth",100))
            self.assertEqual(scan(base).depth_match(0,0,False,300,0,2005,900,1100),(10,"depth",100))
            self.assertEqual(scan(base).depth_match(0,0,True,200,200,0,998,1100),(9.99,"depth",100))
            for change in [dict(stale=True),dict(missing_depth=True),
                           dict(available_at=at("09:30:40"),source_event_time=at("09:30:35")),
                           dict(available_at=at("09:35:00"),source_event_time=at("09:35:00")),
                           dict(source_event_time=at("09:30:59")),dict(source_event_time=at("09:32:01")),
                           dict(available_at=day+" 09:32:00"),dict(ask_price_2=10),
                           dict(ask_volume_2=1.5),dict(bid_price_1=10.02),dict(symbol="000002.SZ")]:
                self.assertEqual(scan(base|change)(0,0,False,100,10),(None,"missingDepth"),change)
            self.assertEqual(scan(base,base|dict(ask_volume_1=150))(0,0,False,100,10),(None,"missingDepth"))
            later=base|dict(available_at=at("09:33:00"),source_event_time=at("09:33:00"),ask_volume_1=500)
            self.assertEqual(scan(later,base)(0,0,False,400,10),(None,"thinBook"))

    def test_no_substitution(self):
        panel=(["2025-01-02"],["000001.SZ"],None,None,{"open":np.array([[10.]])})
        with tempfile.TemporaryDirectory() as t:
            root=Path(t)
            self.assertEqual(observed(panel,root)(0,0,False,100,10),(None,"missingBar"))
            np.savez(root/"5m2025.npz",volume=[[100000]],amount=[[1000000]],open=[[10.]])
            self.assertEqual(observed(panel,root,"depth")(0,0,False,100,10),(None,"missingDepth"))
            self.assertEqual(observed(panel,root)(0,0,False,100,10),(10.01,"vwap"))

    def test_shared_lookup(self):
        import hashlib, json, struct
        from opening_windows import opening_reader
        day, code = "2025-01-02", "000001.SZ"
        key = hashlib.sha256(f"{day}|{code}|1000".encode()).digest()[:16]
        pack = struct.pack("<16siI", key, 5000, 1000)
        manifest = json.dumps(dict(schema="opening-impact-v1",through=day,
            months={"2025-01":dict(bytes=24,sha256=hashlib.sha256(pack).hexdigest())})).encode()
        names = []
        def get(name):
            names.append(name)
            return manifest if name == "index.json" else pack
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            panel = ([day],[code],None,None,{"open":np.array([[10.]])})
            for _ in range(2):
                reader = opening_reader(root,day,get)
                self.assertEqual(reader.coverage_start(), "2025-01-01")
                fill = observed(panel, root, shared=reader)
                self.assertEqual(fill(0,0,False,100,10), (10.06,"vwap"))
                self.assertEqual(fill(0,0,True,100,10), (10.04,"vwap"))
                self.assertEqual(fill(0,0,True,100,11), (None,"missingBar"))
                self.assertEqual(observed(panel,root,"depth",reader)(0,0,True,100,10), (None,"missingDepth"))
            self.assertEqual(names, ["index.json","2025-01.bin"])
            (root/"2025-01.bin").write_bytes(b"x"*24)
            with self.assertRaises(ValueError):
                opening_reader(root,day,lambda _:b"bad")(day,code,10)
            with self.assertRaises(ValueError):
                opening_reader(root,"2025-01-03",get).coverage_start()

    def test_prefetch_sync_warms_and_reuses(self):
        import hashlib, json, struct
        from opening_windows import months_between, sync
        self.assertEqual(months_between("2024-11-05","2025-01-20"),["2024-11","2024-12","2025-01"])
        for start,end in [("2025-01-02","2025-01-01"),("2025-1-2","2025-01-01"),("2025-01-02","")]:
            with self.assertRaises(ValueError):
                months_between(start,end)
        def pack(day):
            return struct.pack("<16siI",hashlib.sha256(f"{day}|000001.SZ|1000".encode()).digest()[:16],5000,1000)
        months={"2024-12":pack("2024-12-02"),"2025-01":pack("2025-01-02")}
        manifest=json.dumps(dict(schema="opening-impact-v1",through="2025-01-31",months={
            k:dict(bytes=len(v),sha256=hashlib.sha256(v).hexdigest()) for k,v in months.items()})).encode()
        names=[]
        def get(name):
            names.append(name)
            return manifest if name=="index.json" else months[name[:-4]]
        with tempfile.TemporaryDirectory() as t:
            first=sync(Path(t),"2024-12-01","2025-01-31",get)
            self.assertEqual((first["through"],first["months"],first["downloaded"],first["reused"],first["missing"]),
                             ("2025-01-31",2,2,0,[]))
            self.assertEqual(names,["index.json","2024-12.bin","2025-01.bin"])
            self.assertEqual(first["packs"]["2025-01"],hashlib.sha256(months["2025-01"]).hexdigest())
            self.assertEqual(first["bytes"],sum(len(v) for v in months.values()))
            names.clear()
            second=sync(Path(t),"2024-11-01","2025-01-31",get)
            self.assertEqual((second["months"],second["downloaded"],second["reused"],second["missing"],second["bytes"]),
                             (2,0,2,["2024-11"],first["bytes"]))
            self.assertEqual(names,[])
            with self.assertRaisesRegex(ValueError,"2025-01-31"):
                sync(Path(t),"2025-02-01","2025-02-28",get)

    def test_lagging_distribution_cutoff(self):
        import gzip, json, hashlib
        from opening_windows import opening_reader, distribution_index
        day, prior = "2024-10-16", "2024-10-15"
        data = gzip.compress(json.dumps(dict(schema="chives-distributions-v1", through=day, actions=[], missing=[], reviews=[])).encode())
        cutoff = prior
        calls = []
        def get(name):
            calls.append(name)
            if name != "index.json":
                return data
            return json.dumps(dict(schema="opening-impact-v1", through=day,
                months={"2024-10":dict(bytes=24,sha256="a"*64)},
                distributions=dict({"from":prior},through=cutoff,bytes=len(data),sha256=hashlib.sha256(data).hexdigest()))).encode()
        with tempfile.TemporaryDirectory() as t:
            with self.assertRaisesRegex(ValueError,prior):
                opening_reader(Path(t),day,get).coverage_start()
            self.assertEqual(calls,["index.json"])
            cutoff=day
            for _ in range(2):
                self.assertEqual(opening_reader(Path(t),day,get).coverage_start(),prior)
            self.assertEqual(calls,["index.json","index.json","distributions.json.gz"])
            with self.assertRaisesRegex(ValueError,"不一致"):
                distribution_index(data, prior, prior)

    def test_distribution_evidence_cache_and_invalid_time(self):
        import gzip, hashlib, json
        from opening_windows import opening_reader, distribution_index
        day, code = "2025-01-03", "000001.SZ"
        row = dict(code=code,id=code+"@"+day,type="cash-dividend",recordDate="2025-01-02",
                   exDate=day,paymentDate=day,cashPerShare=.2,knownAt="2024-12-26T15:59:59.000Z",
                   revision="a"*64,source="https://static.cninfo.com.cn/finalpage/2024-12-26/123.PDF")
        pack = dict(schema="chives-distributions-v1",through=day,actions=[row],reviews=[],
                    missing=[dict(code="600001.SH",filingDate="2024-12-30",exDate=day)])
        data = gzip.compress(json.dumps(pack).encode())
        manifest = json.dumps(dict(schema="opening-impact-v1",through=day,
            distributions=dict(bytes=len(data),sha256=hashlib.sha256(data).hexdigest()),
            months={"2025-01":dict(bytes=24,sha256="a"*64)})).encode()
        calls=[]
        def fetch(name):
            calls.append(name)
            return manifest if name=="index.json" else data
        with tempfile.TemporaryDirectory() as t:
            for _ in range(2):
                reader=opening_reader(Path(t),day,fetch)
                reader.coverage_start()
                actions,missing,_=reader.distributions
                self.assertEqual(actions[day,code],row)
                self.assertIn((day,"600001.SH"),missing)
            self.assertEqual(calls,["index.json","distributions.json.gz"])
        row["knownAt"]="2024-12-25T15:59:59.000Z"
        with self.assertRaises(ValueError):
            distribution_index(gzip.compress(json.dumps(pack).encode()),day)


class ReviewedDistributions(unittest.TestCase):
    def test_reviewed_gaps_only(self):
        import gzip, json
        from opening_windows import distribution_index
        code, day = '603237.SH', '2026-06-09'
        gap = dict(code=code, exDate=day, filingDate='2026-06-03')

        def read(items):
            body = dict(schema='chives-distributions-v1', through=day, actions=[], missing=items, reviews=[])
            return distribution_index(gzip.compress(json.dumps(body).encode()), day)

        actions, missing, _ = read([gap, dict(code=code, exDate='2024-07-08', filingDate='2024-07-02')])
        self.assertFalse(missing)
        self.assertEqual(actions[day, code]['cashForReference'], 0.495)
        self.assertEqual(actions['2024-07-08', code]['stockForReference'], 0.39)
        for gaps in ([gap, gap], [dict(gap, filingDate='2026-06-04')]):
            actions, missing, _ = read(gaps)
            self.assertFalse(actions)
            self.assertIn((day, code), missing)
        self.assertFalse(read([])[0])

    def test_yxt_corrections(self):
        import gzip, json
        from opening_windows import distribution_index
        code, day = '002727.SZ', '2026-09-24'
        reviews = [
  {
    "code": "002727.SZ",
    "filingDate": "2026-09-19",
    "knownAt": "2026-09-19T15:59:59.000Z",
    "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572158.PDF",
    "title": "2026年中期权益分派实施公告（更正后）"
  },
  {
    "code": "002727.SZ",
    "filingDate": "2026-09-19",
    "knownAt": "2026-09-19T15:59:59.000Z",
    "source": "https://static.cninfo.com.cn/finalpage/2026-09-19/1225572157.PDF",
    "title": "2026年中期权益分派实施的更正公告"
  }
]
        def read(items):
            body = dict(schema='chives-distributions-v1', through=day, actions=[],
                        missing=[dict(code=code, exDate=day, filingDate='2026-09-17')], reviews=items)
            return distribution_index(gzip.compress(json.dumps(body).encode()), day)
        actions, missing, pending = read(reviews)
        self.assertFalse(missing or pending)
        self.assertEqual(actions[day, code]['paymentDate'], day)
        for partial in [reviews[:1], reviews * 2, [dict(r, title='其他更正') for r in reviews]]:
            self.assertIn((day, code), read(partial)[1])
