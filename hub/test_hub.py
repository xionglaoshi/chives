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


class StudyPackageTests(unittest.TestCase):
    def test_study_and_replay_boundary(self):
        import sqlite3
        from server import verify_package,save_ranking
        event=sample(1)[2]
        pkg,state=event['package'],event['state']
        pkg['research']=dict(format=1,primary='C',dates=['2025-04-01','2025-04-02'],
            benchmark=[1000000,1000000],symbols=[],trials=[dict(id='C',nav=[1000000,1000000],fills=[],pnl=[],locked=None)],
            checks=[],qualified=[],grids=[])
        verify_package(pkg)
        pkg['research']['trials'][0]['nav'].pop()
        with self.assertRaises(Invalid):verify_package(pkg)
        state['replayThrough']='2025-04-08'
        from server import verify_state
        state['journal']=dict(orders=[],reviews=[],assessment=[],transitions=[],experiments=[
            dict(date='2025-04-09',stage='独立验证',result='待补证',base=.01,candidate=.02,baseLoss=.05,candidateLoss=.04,sales=2)])
        verify_state(state)
        state['journal']['experiments'][0]['prompt']='拒绝'
        with self.assertRaises(Invalid):verify_state(state)
        state['journal']['experiments'][0].pop('prompt')
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE ranking_inputs(uid,bot,cursor,summary,data)')
            save_ranking(db,'u','b',1,'{}',state)
            d=json.loads(db.execute('SELECT data FROM ranking_inputs').fetchone()[0])
            self.assertEqual(d['curve'],state['curve'][-2:])
            self.assertIsNone(d['hits'])


class AssessmentPackageTests(unittest.TestCase):
    def test_requires_explicit_assessment_version(self):
        from server import verify_package
        pkg=sample(1)[2]["package"]
        pkg["strategy"].update(executor="fscore",execution=dict(fixedAllocationPct=10),
            assessment=dict(mode="veto-v1",thesis="改善",entry="核验",invalidation="失效"))
        with self.assertRaises(Invalid):
            verify_package(pkg)
        pkg["format"]=3
        verify_package(pkg)
        del pkg["strategy"]["assessment"]
        with self.assertRaises(Invalid):
            verify_package(pkg)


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

    def test_creation_replay_keeps_curve(self):
        state=dict(self.event["state"],replayThrough="2025-04-08")
        self.send(state=state)
        uri="/v1/bots/"+self.uid+"/"+self.event["bot"]
        saved=self.market.read(uri,{})["state"]
        for key in ("curve","trades","replayThrough"):
            self.assertEqual(saved[key],state[key])
        with self.assertRaises(Invalid):
            self.send(seq=2,state=dict(state,replayThrough="2025-04-09"))

    def test_site_detail_sections(self):
        self.event["state"]["trades"] += [dict(self.event["state"]["trades"][0],at="10:31:00")]
        self.send()
        target="/v2/market/bots/"+self.uid+"/"+self.event["bot"]
        overview=self.market.read(target+"/overview",{})
        self.assertEqual(list(overview),["summary"])
        uri="/v1/bots/"+self.uid+"/"+self.event["bot"]
        self.assertFalse(self.market.read(uri,{"compact":"1"})["state"]["trades"])
        self.assertTrue(self.market.read(uri,{})["state"]["trades"])
        page=self.market.read(target+"/trades",{})
        self.assertEqual(page["items"],list(reversed(self.event["state"]["trades"])))
        self.assertIsNone(page["next"])

    def test_site_security_pages_pin_reporting_sequence(self):
        state=self.event["state"]
        state["positions"]=[dict(state["positions"][0],code=f"POS{i}") for i in range(45)]
        state["research"]=[dict(name="样本",code=f"RES{i}") for i in range(45)]
        self.send()
        detail=f"/v1/bots/{self.uid}/{self.event['bot']}"
        for section in ("positions","research"):
            uri=f"/v2/market/bots/{self.uid}/{self.event['bot']}/{section}"
            first=self.market.read(uri,{})
            self.assertEqual(first["total"],45)
            self.assertEqual(first["items"],state[section][:40])
            self.assertEqual(self.market.read(uri,{"before":str(first["next"]),"seq":"1"})["items"],state[section][40:])
            self.assertEqual(self.market.read(detail,{"compact":"1"})["state"][section],state[section])
            self.assertEqual(self.market.read(detail,{"compact":"2"})["state"][section],[])
        self.send(seq=2)
        with self.assertRaises(Invalid) as error:
            self.market.read(uri,{"before":"40","seq":"1"})
        self.assertEqual(error.exception.status,409)

    def test_site_hit_evidence_filters_unrelated_trades(self):
        state=self.event["state"]
        fill=state["trades"][0]
        state["trades"] += [dict(fill,code="OTHER")]
        state["hits"]=[dict(code=fill["code"],name=fill["name"],date=fill["date"],at=fill["at"])]
        self.send()
        uri="/v2/market/bots/"+self.uid+"/"+self.event["bot"]+"/hits"
        self.assertEqual(self.market.read(uri,{})["trades"],[fill])
        self.assertEqual(self.market.read(uri,{})["hits"],state["hits"])

    def test_site_metric_sort_paginates_missing_and_negative_values(self):
        keys={}
        for index,score in enumerate((0.05,None,-0.02,0.05),1):
            key,recovery,event=sample(index)
            keys[index]=key
            auth="Bearer "+key
            if index!=1:
                self.market.write("/v1/devices",auth,dict(uid=event["uid"],recoveryHash=digest(recovery)))
            else:
                auth="Bearer "+self.key
            event["state"]["metrics"]=dict(daily=None,ytd=score,annual=None,nav=None,drawdown=None,marketValue=None)
            self.market.write("/v1/events",auth,event)
        uri="/v2/market/bots"
        first=self.market.read(uri,{"sort":"ytd","limit":"2"})
        second=self.market.read(uri,{"sort":"ytd","limit":"2","before":str(first["next"]),"revision":str(first["revision"])})
        self.assertEqual([r["cursor"] for r in first["bots"]+second["bots"]],[1,4,3,2])
        self.assertIsNone(second["next"])
        _,_,event=sample(3)
        # Use the registered key from the first pass to revise an item on page two.
        auth="Bearer "+keys[3]
        event["seq"]=2
        event["state"]["metrics"]=dict(daily=None,ytd=0.15,annual=None,nav=None,drawdown=None,marketValue=None)
        self.market.write("/v1/events",auth,event)
        preserved=self.market.read(uri,{"sort":"ytd","limit":"2","before":str(first["next"]),"revision":str(first["revision"])})
        self.assertEqual(preserved["bots"],second["bots"])

    def test_creator_updates_exclude_same_version_reports_and_withdrawal(self):
        self.send()
        self.send(seq=2)
        uri="/v2/market/creator-updates"
        query=dict(author=self.uid)
        self.assertEqual([row["seq"] for row in self.market.read(uri,query)["updates"]],[1])
        version=digest("creator update")
        self.send(seq=3,state=dict(self.event["state"],version=version))
        rows=self.market.read(uri,query)["updates"]
        self.assertEqual([row["seq"] for row in rows],[3,1])
        self.assertEqual(rows[0]["version"],version)
        self.market.write("/v1/withdraw","Bearer "+self.key,dict(uid=self.uid,bot=self.event["bot"],seq=4))
        self.assertEqual(self.market.read(uri,query)["updates"],[])

    def test_market_idea_topic_paginates_and_tracks_public_version(self):
        self.send()
        auth="Bearer "+self.key
        target=dict(uid=self.uid,bot=self.event["bot"],version=self.event["state"]["version"])
        uri="/v2/market/ideas"
        self.assertEqual(self.market.read(uri,{})["ideas"],[])
        stats=dict(count=1,valid=1,up=1,average=3)
        card=dict(start="2025-01-01",end="2025-03-31",window=5,digest=digest("ideas"),
                  mode="estimate",all=stats,included=stats,excluded=dict(count=0,valid=0,up=0,average=None))
        self.market.write("/v1/ideas",auth,dict(target,card=card))
        for i in range(2,26):
            key,recovery,event=sample(i)
            token="Bearer "+key
            self.market.write("/v1/devices",token,dict(uid=event["uid"],recoveryHash=digest(recovery)))
            self.market.write("/v1/events",token,event)
            self.market.write("/v1/ideas",token,dict(uid=event["uid"],bot=event["bot"],version=event["state"]["version"],card=card))
        first=self.market.read(uri,{})
        self.assertEqual(len(first["ideas"]),24)
        args={"before":first["next"]}
        self.assertEqual(self.market.read(uri,args),{"ideas":[dict(target,name="测试选手",card=card)],"next":None})
        new_version=digest("next idea")
        self.send(seq=2,state=dict(self.event["state"],version=new_version))
        self.assertEqual(self.market.read(uri,args)["ideas"],[])
        self.market.write("/v1/ideas",auth,dict(target,version=new_version,card=card))
        self.assertEqual(self.market.read(uri,{})["ideas"][0]["version"],new_version)
        self.market.write("/v1/withdraw",auth,dict(uid=self.uid,bot=self.event["bot"],seq=3))
        self.assertTrue(all(row["uid"]!=self.uid for row in self.market.read(uri,{})["ideas"]))

    def test_market_holdings_counts_distinct_creators_and_withdrawal(self):
        self.event["state"]["trades"] += [dict(self.event["state"]["trades"][0],at="10:00:00")]
        self.send()
        auth="Bearer "+self.key
        other=dict(self.event,bot="other_fund")
        self.market.write("/v1/events",auth,other)
        key,recovery,event=sample(2)
        auth2="Bearer "+key
        self.market.write("/v1/devices",auth2,dict(uid=event["uid"],recoveryHash=digest(recovery)))
        event["state"]["trades"][0]["side"]="卖出"
        self.market.write("/v1/events",auth2,event)
        uri="/v2/market/holdings"
        self.assertEqual(self.market.read(uri,{})["stocks"][0]["bots"],3)
        self.assertEqual(self.market.read(uri,{})["stocks"][0]["creators"],2)
        counts=self.market.read(uri,{})
        self.assertEqual(counts["tradeDay"],"2025-03-31")
        self.assertEqual((counts["stocks"][0]["buyBots"],counts["stocks"][0]["sellBots"]),(2,1))
        code=self.event["state"]["positions"][0]["code"]
        page=self.market.read("/v2/market/bots",{"holding":code,"limit":"1"})
        self.assertEqual(len(page["bots"]),1)
        query={"holding":code,"before":str(page["next"]),"revision":str(page["revision"])}
        self.assertEqual(len(self.market.read("/v2/market/bots",query)["bots"]),2)
        self.market.write("/v1/withdraw",auth2,dict(uid=event["uid"],bot=event["bot"],seq=2))
        row=self.market.read(uri,{})["stocks"][0]
        self.assertEqual((row["bots"],row["creators"]),(2,1))
        self.assertEqual((row["buyBots"],row["sellBots"]),(2,0))
        with self.assertRaises(Invalid) as stale:
            self.market.read("/v2/market/bots",query)
        self.assertEqual(stale.exception.status,409)

    def test_lineage_keeps_public_child_after_parent_withdrawal(self):
        self.send()
        key,recovery,child=sample(2)
        auth="Bearer "+key
        self.market.write("/v1/devices",auth,dict(uid=child["uid"],recoveryHash=digest(recovery)))
        child["state"]["parent"]=dict(uid=self.uid,bot=self.event["bot"],version=self.event["state"]["version"])
        self.market.write("/v1/events",auth,child)
        query={"parent":self.uid+"/"+self.event["bot"]}
        self.assertEqual([row["uid"] for row in self.market.read("/v2/market/bots",query)["bots"]],[child["uid"]])
        self.market.write("/v1/withdraw","Bearer "+self.key,dict(uid=self.uid,bot=self.event["bot"],seq=2))
        self.assertEqual([row["uid"] for row in self.market.read("/v2/market/bots",query)["bots"]],[child["uid"]])
        self.market.write("/v1/withdraw",auth,dict(uid=child["uid"],bot=child["bot"],seq=2))
        self.assertFalse(self.market.read("/v2/market/bots",query)["bots"])

    def test_market_trigram_search_matches_bot_and_creator_updates(self):
        self.send()
        uri="/v2/market/bots"
        self.assertEqual(len(self.market.read(uri,{"q":"测试选手"})["bots"]),1)
        self.assertFalse(self.market.read(uri,{"q":'a"b'})["bots"])
        self.market.write("/v1/profile","Bearer "+self.key,
                          dict(uid=self.uid,name="新创作者",email="",phone="",avatar=""))
        self.assertEqual(len(self.market.read(uri,{"q":"新创作"})["bots"]),1)
        self.send(seq=2,state=dict(self.event["state"],name="改名选手"))
        self.assertFalse(self.market.read(uri,{"q":"测试选手"})["bots"])
        self.assertEqual(len(self.market.read(uri,{"q":"改名选手"})["bots"]),1)

    def test_site_combined_filters(self):
        self.event["state"].update(provider="Codex",metrics={"daily":None,"ytd":0.05,"annual":None,"nav":None,"drawdown":None,"marketValue":None})
        self.send()
        uri="/v2/market/bots"
        self.assertEqual(len(self.market.read(uri,{"host":"codex","model":"sim","min_ytd":"5"})["bots"]),1)
        self.assertFalse(self.market.read(uri,{"host":"other","min_ytd":"0"})["bots"])
        self.assertFalse(self.market.read(uri,{"min_ytd":"5.1"})["bots"])
        title=self.event["package"]["strategy"]["title"]
        matched=self.market.read(uri,{"strategy":title,"host":"codex"})["bots"]
        self.assertEqual([r["strategyTitle"] for r in matched],[title])
        self.assertFalse(self.market.read(uri,{"strategy":"无此策略名称"})["bots"])
        self.assertEqual(self.market.read(uri,{"strategy_kind":"single","strategy":title})["bots"],matched)
        self.assertEqual(matched[0]["strategyKind"],"single")
        self.assertFalse(self.market.read(uri,{"strategy_kind":"composite"})["bots"])
        snapshot=self.market.read(uri,{"strategy":title})
        revised_title="新策略标题"
        package=dict(self.event["package"],strategy=dict(self.event["package"]["strategy"],title=revised_title,composite={"version":1}))
        self.send(seq=2,state=dict(self.event["state"],version=digest("strategy-title-revision")),package=package)
        self.assertFalse(self.market.read(uri,{"strategy":title})["bots"])
        self.assertEqual(self.market.read(uri,{"strategy":revised_title})["bots"][0]["strategyTitle"],revised_title)
        self.assertFalse(self.market.read(uri,{"strategy_kind":"single"})["bots"])
        self.assertEqual(self.market.read(uri,{"strategy_kind":"composite"})["bots"][0]["strategyKind"],"composite")
        previous=self.market.read(uri,{"strategy":title,"strategy_kind":"single","revision":str(snapshot["revision"]),
                                       "before":str(matched[0]["cursor"]+1)})
        self.assertEqual(previous["bots"],matched)

    def test_market_site_page(self):
        self.send()
        first=self.market.read("/v2/market/bots",{"limit":"1","q":"测试"})
        self.assertEqual(len(first["bots"]),1)
        self.assertIn(self.uid,first["owners"])
        self.assertEqual(self.market.read("/v2/market/bots",{"author":self.uid})["bots"],first["bots"])
        self.assertFalse(self.market.read("/v2/market/bots",{"author":"u_"+"0"*32})["bots"])
        self.assertFalse(self.market.read("/v2/market/bots",{"q":"不存在"})["bots"])
        followed=self.uid+"/"+self.event["bot"]
        self.assertEqual(self.market.read("/v2/market/bots",{"follows":followed,"q":"测试"})["bots"],first["bots"])
        self.assertFalse(self.market.read("/v2/market/bots",{"follows":"u_"+"0"*32+"/unlisted"})["bots"])
        self.assertEqual(self.market.read("/v2/market/bots",{"known":str(first["revision"])}),
                         {"unchanged":first["revision"]})
        old=first["bots"][0]
        self.send(seq=2,state=dict(self.event["state"],name="改名选手"))
        args={"before":str(old["cursor"]+1),"revision":str(first["revision"]),"q":"测试"}
        self.assertEqual(self.market.read("/v2/market/bots",args)["bots"],[old])
        self.market.write("/v1/withdraw","Bearer "+self.key,dict(uid=self.uid,bot=self.event["bot"],seq=3))
        self.assertFalse(self.market.read("/v2/market/bots",dict(args,known=str(first["revision"])))["bots"])
        self.market.market_revisions.clear()
        with self.assertRaises(Invalid) as error:
            self.market.read("/v2/market/bots",args)
        self.assertEqual(error.exception.status,409)

    def test_market_lifecycle(self):
        auth="Bearer "+self.key
        self.send()
        patch=dict(uid=self.uid,bot=self.event["bot"],seq=2,stamp=self.event["stamp"],
                   state={"status":"paused"},unchanged=[k for k in self.event["state"] if k!="status"])
        self.market.write("/v1/events",auth,patch)
        self.assertTrue(self.market.write("/v1/events",auth,patch)["duplicate"])
        self.assertEqual(self.market.read("/v1/bots",{})["bots"][0]["status"],"paused")
        args=dict(uid=self.uid,bot=self.event["bot"],seq=3)
        with self.assertRaises(Invalid):self.market.write("/v1/withdraw","Bearer "+"0"*64,args)
        for _ in range(2):self.assertEqual(self.market.write("/v1/withdraw",auth,args)["ack"],3)
        self.assertFalse(self.market.read("/v1/bots",{})["bots"])
        self.assertFalse(self.market.read("/v1/rankings",{})["bots"])
        with self.assertRaises(Invalid):self.send()
        self.send(seq=4)
        self.assertEqual(len(self.market.read("/v1/bots",{})["bots"]),1)

    def test_display_update(self):
        self.send()
        state=dict(self.event["state"],name="新名字",portrait="man-01",introduction="测试说明")
        self.send(seq=2,state=state)
        row=self.market.read("/v1/bots",{})["bots"][0]
        for key in ("name","portrait","introduction","version"):
            self.assertEqual(row[key],state[key])
        with self.assertRaises(Invalid):self.send(seq=3,state=dict(state,introduction="超"*101))

    def test_legacy_archive(self):
        self.send()
        self.send(seq=2,state=dict(self.event["state"],status="archived"))
        self.assertFalse(self.market.read("/v1/bots",{})["bots"])

    def test_site_page_uses_versioned_avatar_references(self):
        self.send()
        avatar="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII="
        body=dict(uid=self.uid,name="测试用户",email="",phone="",avatar=avatar)
        auth="Bearer "+self.key
        self.market.write("/v1/profile",auth,body)
        page=self.market.read("/v2/market/bots",{"avatar_refs":"1"})
        owner=page["owners"][self.uid]
        self.assertNotIn("avatar",owner)
        self.assertEqual(owner["avatarVersion"],digest(avatar))
        uri="/v2/market/avatar/"+self.uid+"/"+owner["avatarVersion"]
        self.assertEqual(self.market.read(uri,{})["avatar"],avatar)
        self.market.write("/v1/profile",auth,dict(body,avatar=""))
        with self.assertRaises(Invalid):self.market.read(uri,{})

    def test_registration(self):
        auth="Bearer "+self.key
        p=dict(uid=self.uid,name="",email="test@example.com",phone="+86 13800000000",avatar="")
        self.assertEqual(self.market.write("/v1/profile",auth,p)["name"],"无名老韭菜0001")
        p["name"]="昵称"
        self.market.write("/v1/profile",auth,p)
        self.send()
        row=self.market.read("/v1/bots",{})["bots"][0]
        self.assertEqual(row["nickname"],"昵称")
        self.assertFalse({"email","phone"} & row.keys())
        key,recovery,event=sample(2)
        auth="Bearer "+key
        self.market.write("/v1/devices",auth,dict(uid=event["uid"],recoveryHash=digest(recovery)))
        for k,v in [("name"," 昵称 "),("email","TEST@example.com"),("phone","13800000000")]:
            other=dict(uid=event["uid"],name="",email="",phone="",avatar="")
            other[k]=v
            with self.assertRaises(Invalid) as err:self.market.write("/v1/profile",auth,other)
            self.assertEqual(err.exception.status,409)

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

    def test_activity_keeps_unfilled_attempts_separate_from_ranked_trades(self):
        state=self.event["state"]
        failed=dict(code="600003.SH",name="未成交样本",status="涨停无法买入",side="买入",date="2026-01-02",at="09:31")
        filled=dict(fill=0,status="部分成交",realizedPnl=None)
        with self.assertRaises(Invalid):
            self.send(state=dict(state,outcomes=[failed]))
        self.send(state=dict(state,outcomes=[filled,failed],revisions=[],studyIndex=[100]))
        path="/v2/market/bots/"+self.uid+"/sample_fund/"
        self.assertEqual(self.market.read(path+"overview",{})["summary"]["fills"],1)
        self.assertEqual(self.market.read(path+"timeline",{})["items"][0]["title"],"初版 · 创建 Bot")
        page=self.market.read(path+"activity",dict(seq="1"))
        self.assertEqual([x["status"] for x in page["items"]],["涨停无法买入","部分成交"])
        self.assertIsNone(page["items"][0]["price"])
        for q in ("600003",state["trades"][0]["code"]):
            self.assertEqual(len(self.market.read(path+"activity",dict(q=q))["items"]),1)
        self.assertEqual(len(self.market.read(path+"trades",{})["items"]),1)

    def test_workbench_lists_and_exposure(self):
        plans=[dict(code=f"{i:06d}.SZ",name="观察股",category="买入受限",price=4.78,
                    date="2026-12-30",hits=1,total=3) for i in range(23)]
        research=[dict(code=r["code"],name=r["name"],price=None,category="主板观察") for r in reversed(plans)]
        curve=[dict(date="2026-12-29",equity=100,weight=0,count=0,benchmark=200),
               dict(date="2026-12-30",equity=None,weight=None,count=1,benchmark=None)]
        state=dict(self.event["state"],plans=plans,research=research,curve=curve,touch=True,researchReady=False)
        for bad in (dict(plans=[dict(plans[0],hits=4)]),dict(plans=[plans[0]]*2),
                    dict(research=[dict(research[0],proof="private")]),dict(curve=[dict(curve[0],weight=-1)])):
            with self.assertRaises(Invalid):
                self.send(state=dict(state,**bad))
        self.send(state=state)
        bot=self.uid+"/sample_fund"
        detail=self.market.read("/v1/bots/"+bot,dict(compact="2"))
        self.assertEqual(detail["summary"]["planCount"],23)
        self.assertNotIn("plans",detail["state"])
        self.assertEqual(detail["state"]["curve"],curve)
        for section in ("research","plans"):
            path="/v2/market/bots/"+bot+"/"+section
            first=self.market.read(path,dict(size="20"))
            last=self.market.read(path,dict(size="20",seq="1",before=str(first["next"])))
            self.assertEqual(first["items"]+last["items"],state[section])
        self.send(seq=2,state=dict(state,plans=[]))
        self.assertEqual(self.market.read(path,{})["total"],0)
        with self.assertRaises(Invalid):
            self.market.read(path,dict(seq="1",before="20"))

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
            event["state"]["status"]="paused" if i==2 else "running"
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




class PortalTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.market=Market(str(Path(tmp.name)/"db"))
        self.path="/v2/market/bots"

    def add(self,n,nav=1.0,ytd=None,drawdown=.02):
        key,recovery,e=sample(n)
        auth="Bearer "+key
        self.market.write("/v1/devices",auth,dict(uid=e["uid"],recoveryHash=digest(recovery)))
        e["state"].update(model="GPT-6.3 Astra",provider="Codex",metrics=dict(daily=0,ytd=ytd,annual=0.1,nav=nav,drawdown=drawdown,marketValue=1500))
        self.market.write("/v1/events",auth,e)
        return auth,e

    def test_boards(self):
        for i in range(1,102):self.add(i)
        for board in ("annual","nav","month","quarter","limits","followers","clones","drawdown"):
            args=dict(sort=board,limit="100",family="chatgpt",band="5",host="Codex",strategy_kind="single")
            first=self.market.read(self.path,args)
            if board=="drawdown":
                self.assertFalse(first["bots"])
                continue
            self.assertEqual(len(first["bots"]),100)
            second=self.market.read(self.path,dict(args,before=str(first["next"]),revision=str(first["revision"])))
            self.assertEqual([x["cursor"] for x in first["bots"]+second["bots"]],list(range(1,102)))

    def test_market_denominator(self):
        _,bot=self.add(1,2)
        def report():
            return self.market.read(self.path+"/"+bot["uid"]+"/"+bot["bot"]+"/report",{})
        self.assertEqual(report()["nav"],dict(value=2,total=1,wins=0))
        for i in range(2,21):self.add(i)
        self.assertEqual(report()["nav"],dict(value=2,total=20,wins=19))
        self.assertEqual(report()["annual"]["wins"],0)
        self.add(21,2)
        self.assertEqual(report()["nav"],dict(value=2,total=21,wins=19))

    def test_missing_scores_tie_below_negative_returns(self):
        _,a=self.add(1)
        _,b=self.add(2,ytd=-.1,drawdown=.01)
        self.add(3,ytd=.2,drawdown=.03)
        self.add(4)
        def report(bot):
            return self.market.read(self.path+"/"+bot["uid"]+"/"+bot["bot"]+"/report",{})
        self.assertEqual(report(a)["ytd"],dict(value=None,total=4,wins=0))
        self.assertEqual(report(b)["ytd"]["wins"],2)
        self.assertEqual(report(a)["drawdown"]["wins"],1)
        self.assertEqual(report(b)["drawdown"]["wins"],3)

    def test_follow_archive_report(self):
        import base64,zipfile,io
        auth,a=self.add(1,2)
        _,b=self.add(2,2.1)
        target=self.path+"/"+b["uid"]+"/"+b["bot"]+"/"
        for enabled in [True,True,False,True]:
            value=self.market.write("/v1/follow",auth,dict(uid=a["uid"],author=b["uid"],bot=b["bot"],enabled=enabled))
            self.assertEqual(value["count"],int(enabled))
        self.assertEqual(self.market.read(target+"info",{})["followers"],1)
        with self.assertRaises(Invalid):self.market.read(self.path,dict(viewer=a["uid"]))
        self.assertEqual(self.market.read(self.path,dict(viewer=a["uid"]),auth=auth)["bots"][0]["uid"],b["uid"])
        self.assertEqual(self.market.read(target+"report",{})["nav"]["wins"],1)
        self.assertEqual(self.market.read(target+"report",{})["annual"]["wins"],0)
        self.assertEqual(len(self.market.read(self.path,dict(band="9"))["bots"]),1)
        self.assertEqual(len(self.market.read(self.path,dict(band="10"))["bots"]),1)
        self.assertIn("创建",self.market.read(target+"timeline",{})["items"][0]["title"])
        self.assertEqual(self.market.read(target+"honors",{})["items"],[])
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(self.market.read(target+"archive",{})["zip"]))) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(json.loads(z.read("state.json"))["positions"],b["state"]["positions"])
            self.assertNotIn("profiles",str(z.namelist()))

    def test_consecutive_days(self):
        from server import portal_summary
        state=sample(1)[2]["state"]
        hit=state["hits"][0]
        state["hits"]=[dict(hit,date="2025-04-"+d) for d in ("01","02","03","03")]
        self.assertEqual(sum(portal_summary(state,{},'')["limitDays"].values()),3)

if __name__=="__main__":
    unittest.main()
