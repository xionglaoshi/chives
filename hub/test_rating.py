import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from contextlib import closing
from rating import score,performance,influence,prepare,drain,ZONE
from server import Market,SESSIONS,SESSION_INDEX,digest
from test_hub import sample

class RatingTests(unittest.TestCase):
    days=[d for d in SESSIONS if '2022-12-31'<d<='2025-12-31']

    def compute(self,changes,market):
        a=b=100
        curve=[]
        benchmark={}
        for day,r,m in zip(self.days,changes,market):
            a*=1+r
            b*=1+m
            curve.append(dict(date=day,equity=a))
            benchmark[day]=b
        return performance(curve,benchmark,SESSIONS,SESSION_INDEX,self.days[-1])

    def test_limits(self):
        self.assertEqual([score(x) for x in [-2,0,1.25,3.75,8]],[0,0,1.3,3.8,5])
        self.assertEqual(influence(0,0,(100,20)),0)
        self.assertEqual(influence(100,20,(100,20)),5)

    def test_equal_index(self):
        changes=[.005,-.003]*400
        s,t=self.compute(changes,changes)
        self.assertEqual((s['I'],s['E'],s['H']),(3,2.5,5))
        self.assertTrue(t['months']>30)
        self.assertTrue(all(x is not None and 0<=x<=5 for x in s.values()))

    def test_smooth_and_volatile(self):
        market=[.003,-.004]*400
        a,_=self.compute([.001]*800,market)
        b,_=self.compute([.05,1.001**2/1.05-1]*400,market)
        self.assertGreater(a['C'],b['C'])
        self.assertEqual(a['E'],5)
        self.assertEqual(b['E'],0)
        flat,_=self.compute([0]*800,market)
        self.assertEqual(flat['C'],3)
        self.assertEqual(flat['V'],0)

    def test_short(self):
        s,t=self.compute([],[])
        self.assertEqual(s,dict(H=0,C=None,I=None,V=None,E=None))
        s,t=self.compute([.001]*6,[.002]*6)
        self.assertEqual(s['I'],0)
        self.assertIsNone(s['E'])
        self.assertIsNone(s['V'])
        self.assertIsNone(s['C'])

    def test_queue_and_archive(self):
        import base64,io,zipfile
        with tempfile.TemporaryDirectory() as tmp:
            market=Market(str(Path(tmp)/'db'))
            def add(i):
                key,recovery,e=sample(i)
                auth='Bearer '+key
                market.write('/v1/devices',auth,dict(uid=e['uid'],recoveryHash=digest(recovery)))
                market.write('/v1/events',auth,e)
                return auth,e
            auth,a=add(1)
            other,b=add(2)
            key=(a['uid'],a['bot'])
            url='/v2/market/bots/'+'/'.join(key)+'/'
            now=datetime(2026,1,2,17,tzinfo=ZONE)
            with closing(market.open()) as c:
                limits=prepare(c,'2026-01','test')
                def run():return drain(c,{},SESSIONS,SESSION_INDEX,'test',limits,now)
                self.assertTrue(market.read(url+'rating',{})['pending'])
                self.assertEqual(run(),2)
                for token,user in ((auth,a),(other,b),(other,b)):
                    market.write('/v1/follow',token,dict(uid=user['uid'],author=key[0],bot=key[1],enabled=True))
                run()
                r=market.read(url+'rating',{})
                self.assertFalse(r['pending'])
                self.assertEqual(r['rating']['stats']['follows'],1)
                self.assertIsNone(r['rating']['scores']['I'])
                self.assertEqual(run(),0)
                with zipfile.ZipFile(io.BytesIO(base64.b64decode(market.read(url+'archive',{})['zip']))) as z:
                    self.assertIn('evaluation/current.json',z.namelist())
                market.write('/v1/withdraw',auth,dict(uid=key[0],bot=key[1],seq=2))
                for table in ('rating_current','rating_history','rating_jobs'):
                    self.assertFalse(c.execute('SELECT 1 FROM '+table+' WHERE uid=? AND bot=?',key).fetchone())
