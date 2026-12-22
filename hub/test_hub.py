"""Run on a disposable database. Never uses the configured public market."""
import json
import gzip
from urllib.error import HTTPError
from pathlib import Path
import secrets
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.request import Request, build_opener, ProxyHandler
import threading
import time
from server import Invalid, Market, Server, digest


def sample(n):
    key=secrets.token_hex(32)
    recovery=secrets.token_hex(32)
    uid="u_"+f"{n:032x}"
    state=dict(name="测试选手",version=digest(str(n)),model="simulation",status="running",
               initial=10000,cash=9000,equity=10500,research=[dict(name="样例",code="TEST")],parent=None,
               positions=[dict(code="TEST",name="样例",shares=100,cost=10,close=15)],
               trades=[dict(code="TEST",name="样例",price=10,cost=0,shares=100,side="买入",at="09:31:00",date="2025-03-31")],
               curve=[dict(date="2025-04-"+day,equity=10000+100*i) for i,day in enumerate(["01","02","03","07","08","09"])],
               hits=[dict(code="TEST",name="样例",date="2025-04-"+day,at="10:00:00") for day in ("03","07")])
    pkg=dict(format=2,id="sample_fund",name="测试选手",release="0.1.1",portrait="test",guide="guide",review="review",
             strategy=dict(botId="sample_fund",title="example"),introduction="intro",persona="test",duties="simulation")
    return key,recovery,dict(uid=uid,bot="sample_fund",state=state,seq=1,stamp="2025-04-09T07:00:00Z",package=pkg)


class Tests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/"test.sqlite"
        self.market=Market(self.path)
        self.key,self.recovery,self.event=sample(1)
        self.uid=self.event["uid"]
        self.market.write("/v1/devices","Bearer "+self.key,dict(uid=self.uid,recoveryHash=digest(self.recovery)))

    def send(self,key=None,**changes):
        return self.market.write("/v1/events","Bearer "+(key or self.key),{**self.event,**changes})

    def test_valuation(self):
        state=self.event["state"]
        route="/v1/bots/"+self.uid+"/"+self.event["bot"]
        mark=dict(day="2025-04-09",phase="live",generated="2025-04-09T03:29:00.000Z")
        for change in [dict(day="2025-02-29"),dict(phase="order"),dict(generated="secret"),dict(path="x")]:
            with self.assertRaises(Invalid):
                self.send(state=dict(state,valuation={**mark,**change}))
        self.send(state=dict(state,valuation=mark))
        final=dict(mark,phase="settled",generated="2025-04-09T07:02:00.000Z")
        self.send(seq=2,state=dict(state,valuation=final))
        self.assertEqual(self.market.read(route,{})["state"]["valuation"],final)
        self.assertEqual([row["valuation"] for row in self.market.read(route+"/history",{})["items"]],[final,mark])

    def test_version_discussion(self):
        route="/v1/discussion"
        target=dict(author=self.uid,bot=self.event["bot"],version=self.event["state"]["version"])
        key,recovery,event=sample(2)
        self.market.write("/v1/devices","Bearer "+key,dict(uid=event["uid"],recoveryHash=digest(recovery)))
        def send(choice,author=False,**kwargs):
            body=dict(target,uid=self.uid if author else event["uid"],topic="risk",choice=choice)
            return self.market.write(route,"Bearer "+(self.key if author else key),{**body,**kwargs})
        with self.assertRaises(Invalid):
            send("ask")
        self.send()
        before=self.market.read("/v1/rankings",{})
        for attempt in (lambda:send("ask",True),lambda:send("review"),lambda:send("planned",uid=self.uid),
                        lambda:send("ask",text="secret"),lambda:send("ask",topic="unknown")):
            with self.assertRaises(Invalid):
                attempt()
        with ThreadPoolExecutor(6) as pool:
            list(pool.map(send,["ask"]*10))
        result=send("planned",True)
        self.assertEqual(result,{"topics":{"risk":{"requests":1,"reply":"planned"}}})
        self.assertEqual(Market(self.path).read(route,target),result)
        self.assertEqual(before,self.market.read("/v1/rankings",{}))
        version=digest("new")
        self.send(seq=2,state=dict(self.event["state"],version=version),package=dict(self.event["package"],guide="updated"))
        self.assertEqual(self.market.read(route,dict(target,version=version)),{"topics":{}})
        self.assertEqual(send("remove")["topics"]["risk"]["requests"],0)
        self.assertEqual(send("remove",True),{"topics":{}})

    def test_trade_rows(self):
        state=self.event["state"]
        row=[state["trades"][0][k] for k in ("code","name","shares","price","cost","date","at","side")]
        empty=dict(state,trades=[])
        for malformed in ([],[row[:-1]],[row+["private"]],[row[:-1]+["other"]],[[{}]*8]):
            with self.assertRaises(Invalid):
                self.send(state=empty,tradeRows=malformed)
        with self.assertRaises(Invalid):
            self.send(tradeRows=[row])
        self.assertEqual(self.send(state=empty,tradeRows=[row])["ack"],1)
        self.assertTrue(self.send()["duplicate"])
        self.assertEqual(self.send(seq=2,state=empty,tradeRows=[row],tradeBase=1)["ack"],2)
        self.assertTrue(self.send(seq=2,state=dict(state,trades=state["trades"]*2))["duplicate"])

    def test_trade_append(self):
        self.send()
        state=self.event["state"]
        first=state["trades"][0]
        second=dict(first,shares=200)
        delta=dict(state,trades=[second])
        for bad in (0,True,2,-1,"1"):
            with self.assertRaises(Invalid):
                self.send(seq=2,state=delta,tradeBase=bad)
        self.assertEqual(self.send(seq=2,state=delta,tradeBase=1)["cursor"],2)
        full=dict(state,trades=[first,second])
        self.assertTrue(self.send(seq=2,state=full)["duplicate"])
        self.send(seq=3,state=delta,tradeBase=2)
        self.assertTrue(self.send(seq=2,state=delta,tradeBase=1)["duplicate"])
        with self.assertRaises(Invalid):
            self.send(seq=2,state=state,tradeBase=1)
        self.assertEqual(self.market.read("/v1/bots/"+self.uid+"/sample_fund",{})["state"]["trades"],
                         [first,second,second])

    def test_private_data_not_published(self):
        pkg=self.event["package"]
        for guide in ['D:\\研究\\私人.csv', '\\\\network\\users\\table.csv', '/home/交易员/secret', '/Users/交易员/secret', '~/Documents/notes', 'file:///tmp/draft.txt', '%USERPROFILE%\\投资\\选股.xlsx', 'access_token = test-only', 'api-key: example-only', 'Bearer\nabcdefghijklmno']:
            with self.subTest(guide=guide),self.assertRaises(Invalid):
                self.send(package=dict(pkg,guide=guide))
        for key in ['apiKey', 'access_token', 'refreshToken', 'client_secret', 'privateKey', 'x-api-key', 'password', 'credentials']:
            with self.subTest(key=key),self.assertRaises(Invalid):
                self.send(package=dict(pkg,strategy={**pkg["strategy"],key:"example-only"}))
        self.assertEqual(self.market.read("/v1/bots",{})["cursor"],0)
        self.send(package=dict(pkg,guide="https://example.org/guide 市盈率 10:1"))

    def test_ledger_privacy_before_commit(self):
        state=self.event["state"]
        for k in ("name","model","status","provider"):
            with self.subTest(field=k),self.assertRaisesRegex(Invalid,"private_value"):
                self.send(state=dict(state,**{k:"api_key=private-marker"}))
        for k in ("research","positions","trades","hits"):
            for field in ("name","code"):
                item=dict(state[k][0],**{field:"/home/test/private"})
                with self.subTest(group=k,field=field),self.assertRaisesRegex(Invalid,"private_value"):
                    self.send(state=dict(state,**{k:[item]}))
        with self.assertRaisesRegex(Invalid,"private_value"):
            self.send(state=dict(state,modelUsage=[dict(model="token=private",calls=1,measured=0,tokens=None)]))
        with self.assertRaisesRegex(Invalid,"private_value"):
            self.send(state=dict(state,trades=[]),tradeRows=[["TEST","password=private",100,10,0,"2025-03-31","09:31:00","买入"]])
        self.assertEqual(self.market.read("/v1/bots",{})["cursor"],0)
        self.assertEqual(self.send()["ack"],1)
        with self.assertRaisesRegex(Invalid,"private_value"):
            self.send(seq=2,tradeBase=1,state=dict(state,trades=[dict(state["trades"][0],at="token=private")]))
        self.assertEqual(self.market.read("/v1/bots",{})["cursor"],1)
        self.assertEqual(self.send(seq=2,tradeBase=1,state=dict(state,trades=[]))["ack"],2)

    def test_models(self):
        groups=[dict(model="a",calls=3,measured=2,tokens=10),dict(model="b",calls=1,measured=0,tokens=None)]
        state=dict(self.event["state"],modelTokens=10,modelUsage=groups)
        for bad in [dict(state,modelTokens=11),dict(state,modelUsage=groups*2),
                    dict(state,modelUsage=[dict(groups[0],calls=1)]),
                    dict(state,modelUsage=[dict(groups[0],prompt="private")])]:
            with self.assertRaises(Invalid):
                self.send(state=bad)
        self.send(state=state)
        path="/v1/bots/"+self.uid+"/sample_fund"
        self.assertEqual(self.market.read(path,{})["state"]["modelUsage"],groups)
        self.assertEqual(self.market.read(path+"/history",{})["items"][0]["modelUsage"],groups)

    def test_version_upgrade_and_rollback(self):
        from contextlib import closing
        # Simulate the pre-index schema and two independent histories.
        with closing(self.market.open()) as db,db:
            db.execute("DROP TRIGGER record_version")
            db.execute("DROP TABLE version_changes")
        a=self.event["state"]["version"]
        b=digest("version-b")
        self.send()
        self.send(seq=2)
        alternate=dict(self.event["state"],version=b)
        self.send(seq=3,state=alternate)
        self.send(seq=4,state=alternate)
        self.send(seq=5)
        key,rec,event=sample(2)
        self.market.write("/v1/devices","Bearer "+key,dict(uid=event["uid"],recoveryHash=digest(rec)))
        self.market.write("/v1/events","Bearer "+key,event)
        path="/v1/bots/"+self.uid+"/sample_fund"
        def versions(service):
            return [(v["seq"],v["version"]) for v in service.read(path,{})["versions"]]
        reopened=Market(self.path)
        self.assertEqual(versions(reopened),[(1,a),(3,b),(5,a)])
        self.assertEqual(len(reopened.read(path.replace(self.uid,event["uid"]),{})["versions"]),1)
        self.send(seq=6)
        self.send(seq=7,state=alternate)
        self.assertTrue(self.send(seq=7,state=alternate)["duplicate"])
        with self.assertRaises(Invalid):
            self.send(seq=7)
        self.assertEqual(versions(Market(self.path)),[(1,a),(3,b),(5,a),(7,b)])
        with closing(reopened.open()) as db:
            db.execute("BEGIN")
            db.execute("INSERT INTO events(uid,bot,seq,digest,stamp,received,payload) SELECT uid,bot,8,digest,stamp,received,payload FROM events WHERE uid=? AND seq=1",(self.uid,))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM version_changes WHERE uid=?",(self.uid,)).fetchone()[0],5)
            db.rollback()
        self.assertEqual(versions(reopened),[(1,a),(3,b),(5,a),(7,b)])

    def test_permissions(self):
        with self.assertRaises(Invalid):
            self.send(secrets.token_hex(32))
        for state in [dict(self.event["state"],userPortfolio="private"),dict(self.event["state"],cash=float("nan"))]:
            with self.assertRaises(Invalid):
                self.send(state=state)
        with self.assertRaises(Invalid):
            self.send(package=dict(self.event["package"],guide="token=PRIVATE_TEST"))
        self.assertEqual(self.market.read("/v1/bots",{})["bots"],[])

    def test_research_in_progress(self):
        state=self.event["state"]
        for value in ("private",None,{}):
            with self.assertRaises(Invalid):
                self.send(state=dict(state,researchPhase=value))
        self.send(state=dict(state,researchPhase="opening"))
        path="/v1/bots/"+self.uid+"/sample_fund"
        self.assertEqual(self.market.read(path,{})["state"]["researchPhase"],"opening")
        self.send(seq=2)
        self.assertNotIn("researchPhase",self.market.read(path,{})["state"])
        items=self.market.read(path+"/history",{})["items"]
        self.assertEqual([r.get("researchPhase") for r in items],[None,"opening"])
        self.assertEqual(items[0]["trades"],[])
        self.assertEqual(items[0]["positions"],items[1]["positions"])

    def test_public_history(self):
        self.send()
        self.send(seq=2,state=dict(self.event["state"],model="host-b",status="paused",modelTokens=431,positions=[],research=[]))
        path="/v1/bots/"+self.uid+"/sample_fund/history"
        first=Market(self.path).read(path,dict(limit=1))
        self.assertEqual(first["next"],2)
        self.assertEqual(first["items"][0]["status"],"paused")
        self.assertEqual(first["items"][0]["modelTokens"],431)
        self.assertEqual(first["items"][0]["trades"],[])
        older=self.market.read(path,dict(before=first["next"]))
        self.assertIsNone(older["next"])
        self.assertEqual(older["items"][0]["status"],"running")
        self.assertEqual(older["items"][0]["positions"][0]["shares"],100)
        self.assertEqual(len(older["items"][0]["trades"]),1)
        self.assertEqual(len(older["items"][0]["research"]),1)
        for private in [self.key,self.recovery,"package","digest","device"]:
            self.assertNotIn(private,json.dumps([first,older]))

    def test_replay(self):
        self.assertEqual(self.send()["ack"],1)
        self.assertTrue(self.send()["duplicate"])
        with self.assertRaises(Invalid):
            self.send(seq=3)
        with self.assertRaises(Invalid):
            self.send(state=dict(self.event["state"],equity=1000000))
        with self.assertRaises(Invalid):
            self.send(seq=2,state=dict(self.event["state"],trades=[]))
        self.assertEqual(self.send(seq=2)["ack"],2)
        self.assertEqual(self.send(seq=3)["ack"],3)
        board=Market(self.path).read("/v1/rankings",{})
        self.assertAlmostEqual(board["bots"][0]["return5"],0.05)
        self.assertEqual(board["bots"][0]["hits"],1)
        self.assertEqual(board["cursor"],3)
        self.assertEqual(self.market.read("/v1/rankings",{}),board)

    def test_recovery_heads(self):
        self.send()
        def rotate(heads):
            return self.market.write("/v1/recovery","Bearer "+self.recovery,dict(uid=self.uid,deviceHash=digest("next"),recoveryHash=digest("new"),headsHash=digest(json.dumps(heads))))
        for heads in ([],[["sample_fund",2]]):
            with self.assertRaises(Invalid):
                rotate(heads)
        self.send(seq=2)
        with self.assertRaises(Invalid):
            rotate([["sample_fund",1]])
        self.assertTrue(rotate([["sample_fund",2]])["rotated"])

    def test_recovery(self):
        self.send()
        key=secrets.token_hex(32)
        self.market.write("/v1/recovery","Bearer "+self.recovery,dict(uid=self.uid,deviceHash=digest(key),recoveryHash=digest("new")))
        with self.assertRaises(Invalid):
            self.send(seq=2)
        self.assertEqual(self.send(key,seq=2)["ack"],2)

    def test_calendar_is_independent_of_bad_client_dates(self):
        self.send()
        original=self.market.read("/v1/rankings",{})
        for i,bad in enumerate(("2025-04-12","2099-12-31","2025-05-01"),2):
            key,rec,event=sample(i)
            self.market.write("/v1/devices","Bearer "+key,dict(uid=event["uid"],recoveryHash=digest(rec)))
            event["state"]["curve"].append(dict(date=bad,equity=12000))
            self.market.write("/v1/events","Bearer "+key,event)
        board=self.market.read("/v1/rankings",{})
        self.assertEqual(board["dates"],original["dates"])
        self.assertEqual(board["bots"][0],original["bots"][0])
        self.assertTrue(all(r["return5"] is None and r["hits"] is None for r in board["bots"][1:]))

    def test_ranking_reasons_use_existing_books(self):
        self.send()
        for i in (2,3,4):
            key,recovery,event=sample(i)
            event["state"]["status"]="paused" if i==2 else "archived"
            curve=event["state"]["curve"]
            if i==2:
                curve[1]["equity"]=None
                curve.pop(3)
            elif i==3:
                curve[0]["equity"]=0
            else:
                del event["state"]["hits"]
            self.market.write("/v1/devices","Bearer "+key,dict(uid=event["uid"],recoveryHash=digest(recovery)))
            self.market.write("/v1/events","Bearer "+key,event)
        rows={int(r["uid"][2:],16):r for r in Market(self.path).read("/v1/rankings",{})["bots"]}
        self.assertNotIn("rankingIssue",rows[1])
        self.assertEqual(rows[2]["rankingIssue"],"missing")
        self.assertEqual(rows[2]["missingCloses"],["2025-04-02","2025-04-07"])
        self.assertEqual(rows[3]["rankingIssue"],"base")
        self.assertEqual(rows[4]["rankingIssue"],"hits")
        self.assertEqual(rows[4]["return5Rank"],1)
        self.assertNotIn("hitsRank",rows[4])
        self.assertTrue(all("return5Rank" not in rows[i] for i in (2,3)))

    def test_missing_close_does_not_extend_the_window(self):
        curve=self.event["state"]["curve"]
        curve.pop(2)
        curve.insert(0,dict(date="2025-03-31",equity=9800))
        self.send()
        board=self.market.read("/v1/rankings",{})
        self.assertEqual(len(board["dates"]),5)
        self.assertEqual(board["bots"][0]["rankingIssue"],"window")
        self.assertIsNone(board["bots"][0]["return5"])

    def test_receipt_time_controls_the_close(self):
        from unittest.mock import patch
        with patch("server.now",return_value="2025-04-09T06:59:59+00:00"):
            self.send()
        board=self.market.read("/v1/rankings",{})
        self.assertEqual(board["dates"][-1],"2025-04-08")
        self.assertIsNone(board["bots"][0]["return5"])
        with patch("server.now",return_value="2025-04-09T07:00:00+00:00"):
            self.send(seq=2)
        self.assertEqual(self.market.read("/v1/rankings",{})["bots"][0]["return5"],0.05)

    def test_rolling_year_on_existing_books(self):
        from server import SESSIONS
        days=[d for d in SESSIONS if "2025-01-01"<=d<"2026-02-01"]
        self.assertEqual(len(days),263)
        key,rec,other=sample(2)
        self.market.write("/v1/devices","Bearer "+key,dict(uid=other["uid"],recoveryHash=digest(rec)))
        users=[(self.key,self.event),(key,other)]
        gaps={40,120,240}
        for _,event in users:
            state=event["state"]
            state.update(curve=[],hits=[])
            state["trades"][0]["date"]="2024-12-31"
        for i,day in enumerate(days):
            for j,(token,event) in enumerate(users):
                if j and i in gaps:
                    continue
                state=event["state"]
                close=10+((i*(1+j))%17)
                state["positions"][0]["close"]=close
                state["equity"]=9000+100*close
                state["curve"].append(dict(date=day,equity=state["equity"]))
                if i%(7+j)==0:
                    state["hits"].append(dict(date=day,code="TEST",name="样例",at="10:00:00"))
                event.update(seq=len(state["curve"]),stamp=day+"T07:01:00Z")
                ack=self.market.write("/v1/events","Bearer "+token,event)
                self.assertEqual(ack["ack"],event["seq"])
                if i%31==0:
                    self.assertTrue(self.market.write("/v1/events","Bearer "+token,event)["duplicate"])
            if i in (41,125,245):
                self.market=Market(self.path)
            if i<5:
                continue
            board=self.market.read("/v1/rankings",{})
            self.assertEqual(board["dates"],days[i-5:i+1])
            self.assertEqual(len(board["bots"]),2)
            expected={}
            for j,(_,event) in enumerate(users):
                if j and gaps.intersection(range(i-5,i+1)):
                    expected[event["uid"]]=(None,None)
                    continue
                start=100+(i-5)*(j+1)%17
                end=100+i*(j+1)%17
                hit=int(any(k%(7+j)==0 for k in range(i-4,i+1)))
                expected[event["uid"]]=(round((end-start)/start,10),hit)
            for row in board["bots"]:
                for k,metric in enumerate(("return5","hits")):
                    value=expected[row["uid"]][k]
                    self.assertEqual(row[metric],value,(day,row["uid"]))
                    rank=None if value is None else 1+sum(
                        pair[k] is not None and pair[k]>value for pair in expected.values())
                    self.assertEqual(row.get(metric+"Rank"),rank,(day,row["uid"]))
        for _,event in users:
            record=self.market.read("/v1/bots/"+event["uid"]+"/"+event["bot"],{})
            self.assertEqual(record["state"],event["state"])

    def test_ranking_uses_exchange_time_not_timestamp_spelling(self):
        state=self.event["state"]
        base=state["trades"][0]
        day="2025-04-03"
        state["trades"]=[
            dict(base,date=day,code=code,at=stamp) for code,stamp in (
                ("BEFORE","2025-04-03T01:59:59.999Z"),
                ("SAME","2025-04-03T02:00:00Z"),
                ("AFTER","10:00:01"),
                ("LOCAL","09:59:59"),
                ("SOLD","09:30:00"))]
        state["trades"].append(dict(base,date=day,code="SOLD",side="卖出",at="2025-04-03T09:59:59+08:00"))
        state["hits"]=[dict(state["hits"][0],code=code,at="2025-04-03T10:00:00+08:00")
                       for code in ("BEFORE","SAME","AFTER","LOCAL","SOLD")]
        self.send()
        self.assertEqual(self.market.read("/v1/rankings",{})["bots"][0]["hits"],2)
        from contextlib import closing
        with closing(self.market.open()) as db,db:
            snapshot=db.execute("SELECT state FROM bots").fetchone()[0]
            db.execute("UPDATE ranking_inputs SET recent=json_object('curve',json_extract(recent,'$.curve'),'hits',4)")
        restored=Market(self.path)
        self.assertEqual(restored.read("/v1/rankings",{})["bots"][0]["hits"],2)
        with closing(restored.open()) as db:
            self.assertEqual(db.execute("SELECT state FROM bots").fetchone()[0],snapshot)
            with db:
                db.execute("UPDATE ranking_inputs SET recent='{'")
        self.assertEqual(Market(self.path).read("/v1/rankings",{})["bots"][0]["hits"],2)

    def test_only_session_hits_survive_projection_rebuild(self):
        from contextlib import closing
        state=self.event["state"]
        original=state["hits"][0]
        for seq,(stamp,count) in enumerate((("09:24:59",0),("09:25:00",1),("11:30:00",1),
                ("11:30:01",0),("2025-04-03T04:59:59Z",0),("13:00:00",1),("15:00:00",1),("15:00:01",0)),1):
            state["hits"]=[dict(original,at=stamp)]
            self.send(seq=seq)
            self.assertEqual(self.market.read("/v1/rankings",{})["bots"][0]["hits"],count,stamp)
        with closing(self.market.open()) as db,db:
            db.execute("UPDATE ranking_inputs SET recent=json_set(recent,'$.clock',1,'$.hits',1)")
        restored=Market(self.path)
        self.assertEqual(restored.read("/v1/rankings",{})["bots"][0]["hits"],0)
        self.assertEqual(restored.read("/v1/bots/"+self.uid+"/sample_fund",{})["state"]["hits"],state["hits"])

    def test_bad_hit_clock_does_not_disable_return_ranking(self):
        for seq,stamp in enumerate(("n/a","2025-04-02T02:00:00Z","25:00:00","2025-04-03T10:00:00+08:60"),1):
            self.event["state"]["hits"]=[dict(self.event["state"]["hits"][0],at=stamp)]
            self.send(seq=seq)
            row=self.market.read("/v1/rankings",{})["bots"][0]
            self.assertIsNone(row["hits"])
            self.assertNotIn("hitsRank",row)
            self.assertEqual(row["return5Rank"],1)

    def test_ranking_window_and_rebuild(self):
        state=self.event["state"]
        base=state["trades"][0]
        # Same-time purchases do not count. Unsorted fills, a full exit before
        # a second hit, and multiple hits for the same code are intentional.
        state["trades"]=[
            dict(base,code="LATE",date="2025-04-03",at="10:00:00"),
            dict(base,code="EXIT",date="2025-04-03",side="卖出"),
            dict(base,code="EXIT"),base]
        state["hits"].extend(dict(state["hits"][0],code=code) for code in ("EXIT","LATE"))
        self.send()
        def board():
            return self.market.read("/v1/rankings",{})
        initial=board()
        self.assertEqual(initial["bots"][0]["hits"],1)
        self.assertEqual(initial["bots"][0]["return5"],0.05)
        key,rec,event=sample(42)
        self.market.write("/v1/devices","Bearer "+key,dict(uid=event["uid"],recoveryHash=digest(rec)))
        event["state"]["curve"].append(dict(date="2025-04-10",equity=9090))
        del event["state"]["hits"]
        self.market.write("/v1/events","Bearer "+key,event)
        updated=board()
        self.assertEqual(updated["dates"][0],"2025-04-02")
        self.assertEqual(updated["bots"][0]["return5"],-0.1)
        self.assertIsNone(updated["bots"][0]["hits"])
        self.assertIsNone(updated["bots"][1]["return5"])
        self.assertIsNone(updated["bots"][1]["hits"])
        state["curve"].append(dict(date="2025-04-10",equity=11110))
        self.send(seq=2)
        current=board()
        self.assertEqual(current["bots"][0]["return5"],0.1)
        self.assertEqual(current["bots"][0]["hits"],1)
        from contextlib import closing
        with closing(self.market.open()) as db,db:
            db.execute("DELETE FROM ranking_inputs WHERE uid=?",(self.uid,))
            db.execute("UPDATE ranking_inputs SET cursor=-1,recent='{}'")
        self.assertEqual(Market(self.path).read("/v1/rankings",{}),current)
        with closing(self.market.open()) as db,db:
            db.execute("DROP TABLE ranking_inputs")
        self.assertEqual(Market(self.path).read("/v1/rankings",{}),current)

    def test_trade_increment(self):
        path="/v1/bots/"+self.uid+"/sample_fund"
        prev=self.send()["cursor"]
        query=dict(known=str(prev),fills="1",version=self.event["state"]["version"])
        key,rec,event=sample(2)
        self.market.write("/v1/devices","Bearer "+key,dict(uid=event["uid"],recoveryHash=digest(rec)))
        foreign=self.market.write("/v1/events","Bearer "+key,event)["cursor"]
        state=self.event["state"]
        for seq in (2,3):
            state["trades"].append(dict(state["trades"][0],shares=seq))
            self.send(seq=seq)
        result=self.market.read(path,query)
        self.assertEqual(result["state"]["trades"],state["trades"][1:])
        self.assertNotIn("package",result)
        for change in (dict(fills="2"),dict(known=str(foreign)),dict(known="999999")):
            complete=self.market.read(path,{**query,**change})
            self.assertNotIn("appendTo",complete)
            self.assertEqual(complete["state"]["trades"],state["trades"])
        state["version"]=digest("new")
        self.send(seq=4,package=dict(self.event["package"],guide="next"))
        updated=self.market.read(path,query)
        self.assertEqual(updated["package"]["guide"],"next")
        self.assertEqual(updated["appendTo"],prev)
        self.assertEqual(self.market.read(path+"/"+query["version"],query)["state"]["trades"],state["trades"])

    def test_wire_matches_current_historical_and_incremental_detail(self):
        from server import encode, DetailParts
        path="/v1/bots/"+self.uid+"/sample_fund"
        old=self.event["state"]["version"]
        first=self.send()["cursor"]
        updated=dict(self.event["state"],version=digest("changed"),name='引号 " 与换行')
        self.send(seq=2,state=updated,package=dict(self.event["package"],guide='新版 "内容"\n第二段'))
        for route,query in [(path,{}),(path,{"known":str(first)}),
                            (path+"/"+old,{"known":str(first),"fills":"1"})]:
            parts=self.market.read(route,query,wire=True)
            self.assertIsInstance(parts,DetailParts)
            self.assertEqual(b"".join(parts),encode(self.market.read(route,query)).encode())
        for query in ({"known":"2"},{"known":"1","fills":"1","version":old}):
            self.assertEqual(self.market.read(path,query,wire=True),self.market.read(path,query))
        with self.assertRaises(Invalid):
            self.market.read(path+"/"+digest("absent"),{},wire=True)

    def test_detail_cursor(self):
        path="/v1/bots/"+self.uid+"/sample_fund"
        cursor=self.send()["cursor"]
        known={"known":str(cursor)}
        self.assertEqual(self.market.read(path,known),dict(uid=self.uid,bot="sample_fund",unchanged=cursor))
        self.assertIn("package",self.market.read(path+"/"+self.event["state"]["version"],known))
        self.send(seq=2)
        self.assertEqual(self.market.read(path,known)["summary"]["seq"],2)
        with self.assertRaises(Invalid):
            self.market.read(path+"_gone",known)

    def test_large_history(self):
        server=Server(0,self.path.parent/"compressed.sqlite")
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        server.market.write("/v1/devices","Bearer "+self.key,dict(uid=self.uid,recoveryHash=digest(self.recovery)))
        endpoint="http://127.0.0.1:"+str(server.server_address[1])+"/v1/events"
        local=build_opener(ProxyHandler({}))
        def post(raw):
            request=Request(endpoint,data=raw,headers={"Content-Type":"application/json",
                "Content-Encoding":"gzip","Authorization":"Bearer "+self.key})
            with local.open(request,timeout=10) as response:
                return json.load(response)
        trades=self.event["state"]["trades"]
        trades[:]=[dict(trades[0],shares=100+i) for i in range(12000)]
        raw=json.dumps(self.event,ensure_ascii=False).encode()
        packed=gzip.compress(raw,compresslevel=1)
        self.assertGreater(len(raw),1500000)
        self.assertLess(len(packed),1500000)
        for bad,code in [(b"invalid",400),(packed[:-2],400),(packed+packed,400),
                         (gzip.compress(b" "*8000001),413)]:
            with self.assertRaises(HTTPError) as err:
                post(bad)
            with err.exception as response:
                self.assertEqual(response.code,code)
        self.assertEqual(post(packed)["ack"],1)
        self.assertTrue(post(gzip.compress(raw))["duplicate"])
        trades.append(dict(trades[0],shares=13000))
        self.event["seq"]=2
        self.assertEqual(post(gzip.compress(json.dumps(self.event).encode()))["ack"],2)
        detail=server.market.read("/v1/bots/"+self.uid+"/sample_fund",{})
        self.assertEqual(detail["state"]["trades"],trades)
        print("12000 trades",len(raw),"->",len(packed),"bytes; 12001 read back")

    def test_burst(self):
        server=Server(0,self.path.parent/"burst.sqlite")
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        base="http://127.0.0.1:"+str(server.server_address[1])
        def send(n):
            local=build_opener(ProxyHandler({}))
            key,recovery,ev=sample(n)
            def post(path,obj):
                req=Request(base+path,data=json.dumps(obj).encode(),headers={"Authorization":"Bearer "+key,"Content-Type":"application/json"})
                with local.open(req,timeout=20) as r:
                    return json.load(r)
            post("/v1/devices",dict(uid=ev["uid"],recoveryHash=digest(recovery)))
            t=time.monotonic()
            self.assertEqual(post("/v1/events",ev)["ack"],1)
            if n%10==0:
                self.assertTrue(post("/v1/events",ev)["duplicate"])
            return time.monotonic()-t
        with ThreadPoolExecutor(max_workers=100) as pool:
            times=sorted(pool.map(send,range(100)))
        board=server.market.read("/v1/rankings",{})
        self.assertEqual(len(board["bots"]),100)
        self.assertEqual(board["cursor"],100)
        self.assertTrue(all(x["hitsRank"]==1 and x["return5Rank"]==1 for x in board["bots"]))
        print(f"100 bots, 10 retries, p95 {times[94]:.3f}s, peak {times[-1]:.3f}s")


if __name__=="__main__":
    unittest.main()
