import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from contextlib import closing
from rating import score,performance,influence,prepare,drain,ZONE,VERSION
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

    def test_replay_counts_only_eligible_closes_and_does_not_bridge_gaps(self):
        days=self.days[:7]
        points=[dict(date=d,equity=v) for d,v in zip(days,[100,None,101,102,103,104,105])]
        points.extend([points[0],dict(date='2023-01-07',equity=300)])
        prices={d:200-i for i,d in enumerate(days)}
        _,s=performance(points,prices,SESSIONS,SESSION_INDEX,days[5],replay_through=days[3])
        self.assertEqual((s['first'],s['last'],s['days'],s['replayDays']),(days[0],days[5],5,3))
        self.assertEqual((s['matched'],s['downDays']),(3,3))

    def test_replay_reports_refresh_existing_bots_and_extend_after_settlement(self):
        with tempfile.TemporaryDirectory() as tmp:
            market=Market(str(Path(tmp)/'db'))
            token,recovery,e=sample(1)
            auth='Bearer '+token
            market.write('/v1/devices',auth,dict(uid=e['uid'],recoveryHash=digest(recovery)))
            state=e['state']
            boundary=state['replayThrough']='2025-04-08'
            state['valuation']=dict(day='2025-04-09',phase='live',generated='2025-04-09T06:00:00.000Z')
            market.write('/v1/events',auth,e)
            url='/v2/market/bots/'+e['uid']+'/'+e['bot']+'/rating'
            prices={p['date']:p['equity'] for p in state['curve']}
            revision=VERSION+'-fixture'
            now=datetime(2025,4,9,17,tzinfo=ZONE)
            with closing(market.open()) as c:
                prepare(c,'2025-04','CHIVES-1.1-fixture')
                with c:
                    c.execute('DELETE FROM rating_jobs')
                    c.execute("""INSERT INTO rating_current SELECT uid,bot,cursor,
                        '{"version":"CHIVES-1.1","stats":{"days":1}}' FROM bots""")
                limits=prepare(c,'2025-04',revision)
                def run():return drain(c,prices,SESSIONS,SESSION_INDEX,revision,limits,now)
                self.assertTrue(market.read(url,{})['pending'])
                self.assertEqual(run(),1)
                report=market.read(url,{})['rating']
                self.assertEqual(report['version'],VERSION)
                s=report['stats']
                self.assertEqual((s['first'],s['last'],s['days'],s['replayDays']),('2025-04-01',boundary,5,5))
                self.assertEqual((s['replayThrough'],s['unsettledDay']),(boundary,'2025-04-09'))
                prepare(c,'2025-04',revision)
                self.assertEqual(run(),0)
                state['valuation'].update(phase='settled',generated='2025-04-09T07:00:00.000Z')
                market.write('/v1/events',auth,dict(e,seq=2))
                self.assertEqual(run(),1)
                report=market.read(url,{})['rating']
                self.assertEqual(report['ledger'],2)
                s=report['stats']
                self.assertEqual((s['last'],s['days'],s['replayDays'],s['matched']),('2025-04-09',6,5,5))
                self.assertEqual(s['base'],'2025-04-01')
                self.assertEqual(report['scores']['I'],3)
                self.assertNotIn('unsettledDay',s)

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
                self.assertEqual(r['rating']['stats']['days'],6)
                self.assertNotIn('replayDays',r['rating']['stats'])
                self.assertEqual(r['rating']['stats']['follows'],1)
                self.assertIsNone(r['rating']['scores']['I'])
                self.assertEqual(run(),0)
                with zipfile.ZipFile(io.BytesIO(base64.b64decode(market.read(url+'archive',{})['zip']))) as z:
                    self.assertIn('evaluation/current.json',z.namelist())
                market.write('/v1/withdraw',auth,dict(uid=key[0],bot=key[1],seq=2))
                for table in ('rating_current','rating_history','rating_jobs'):
                    self.assertFalse(c.execute('SELECT 1 FROM '+table+' WHERE uid=? AND bot=?',key).fetchone())
