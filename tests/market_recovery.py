"""Isolated HTTP 503 before and after commit, with an independent workbench reader."""
import os
import sqlite3
from contextlib import closing
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from share_profiles import ROOT, profile, request
sys.path.insert(0, str(ROOT))
from hub.server import Server, check


CLIENT = """
import {MarketSync} from './src/market-sync.ts';
import {packageFixture} from './test/hub-fixture.ts';
import assert from 'node:assert/strict';
const [dir,url,phase,stage]=process.argv.slice(1);
assert.equal(new URL(url).hostname,'127.0.0.1');
const base=packageFixture();
let seq=1;
const sources=()=>Array.from({length:6},(_,i)=>{
  const id='player_'+i,model='model'+i;
  const trades=Array.from({length:seq},(_,j)=>({code:'600519.SH',name:'模拟测试',shares:100,
    price:10,cost:1,date:'2026-12-08',side:'买入',at:'09:3'+j+':00'}));
  return {model,modelTokens:seq*10,modelUsage:[{model,calls:seq,measured:seq,tokens:seq*10}],
    fund:{identity:{id,name:'选手'+i,ownerId:sync.uid},revisions:{active:()=>({...base,guide:base.guide+stage+'规则'+i+'批次'+seq})}},
    account:{currentResearch:{phase:'close',stocks:[{code:'600519.SH',name:stage+'调研'+i+'批次'+seq}]},
      report:()=>({initial:10000,status:'running',curve:[],trades:trades.reverse(),
        last:{cash:10000-1001*seq,equity:10000-seq,positions:[{code:'600519.SH',name:'模拟测试',
          shares:seq*100,cost:10,close:10}]}})}};
});
const sync=new MarketSync(dir,sources,url);
try{
  if(phase==='start'){
    for(seq=1;seq<=3;seq++)sync.capture();
    await sync.flush();
    assert.equal(sync.status().pending,3,JSON.stringify(sync.status()));
    assert.match(sync.status().problem,/503/);
  }else{
    assert.equal(sync.status().pending,3);
    await sync.flush();
    assert.equal(sync.status().pending,0,JSON.stringify(sync.status()));
    assert.ok(sync.status().bots.every(x=>x.ack===3));
  }
}finally{await sync.close();}
"""


def browser_check(url,owners):
    from playwright.sync_api import sync_playwright, expect
    assert url.startswith("http://127.0.0.1:")
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=os.environ.get("CHIVES_TEST_BROWSER") or None)
        page=browser.new_page(viewport={"width":390,"height":844})
        errors=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        page.goto(url+"/#/bots/market")
        market=page.locator(".public-market")
        cards=market.locator(".pm-card")
        expect(cards).to_have_count(12)
        for owner,stage in owners.items():
            key="player_0@"+owner
            market.get_by_label("搜索 Bot").fill(key)
            expect(cards).to_have_count(1)
            expect(cards).to_contain_text("成交 3")
            cards.click()
            expect(market.locator(".pm-id")).to_contain_text(key)
            market.get_by_text("持仓与调研",exact=True).click()
            expect(market).to_contain_text("300 股")
            expect(market).to_contain_text(stage+"调研0批次3")
            market.get_by_text("策略与版本",exact=True).click()
            expect(market).to_contain_text(stage+"规则0批次3")
            market.get_by_text("上报记录",exact=True).click()
            expect(market.locator(".pm-history > details")).to_have_count(3)
            market.get_by_text("返回市场",exact=False).first.click()
        assert not errors,errors
        print("390px workbench matched both same-name owners after HTTP recovery")
        browser.close()


def verify():
    with tempfile.TemporaryDirectory(prefix="市场中断 ") as tmp, Server(0, Path(tmp)/"hub.db") as hub:
        endpoint=f"http://127.0.0.1:{hub.server_port}"
        write=hub.market.write
        attempts=[]
        def interrupt(route, auth, data):
            if route!="/v1/events":
                return write(route,auth,data)
            bot,seq=data["bot"],data["seq"]
            fail=bot=="player_0" and not attempts
            attempts.append((bot,seq))
            if fail and stage=="before":
                check(False,"busy",503)
            result=write(route,auth,data)
            if fail:
                check(False,"unavailable",503)
            if bot=="player_0" and seq==1:
                assert result["duplicate"]==(stage=="after")
            return result
        hub.market.write=interrupt
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            with profile(Path(tmp)/"viewer",endpoint) as viewer:
                market=viewer+"/api/chivesmcp/market/"
                viewer_id=request(market+"status")["uid"]
                owners={}
                for index,stage in enumerate(("before","after")):
                    attempts.clear()
                    for phase in ("start","resume"):
                        subprocess.run(["node","--import","tsx","--input-type=module","-e",CLIENT,
                                        str(Path(tmp)/stage),endpoint,phase,stage],cwd=ROOT/"apps/server",check=True,timeout=35)
                        page=request(market+"bots?refresh=1")
                        assert not page.get("offline")
                        if phase=="start":
                            assert attempts.count(("player_0",1))==1 and len(attempts)==16
                            assert page["cursor"]==18*index+15+(stage=="after")
                            assert sum(row["seq"]==3 for row in page["bots"])==6*index+5
                            continue
                        assert page["cursor"]==18*(index+1)
                        assert [s for b,s in attempts if b=="player_0"]==[1,1,2,3]
                        assert len(page["bots"])==6*(index+1)
                        assert len({r["uid"] for r in page["bots"]})==index+1
                        owner,={r["uid"] for r in page["bots"]}-owners.keys()
                        owners[owner]=stage
                        for row in page["bots"]:
                            assert row["uid"]!=viewer_id and row["seq"]==3
                            label=owners[row["uid"]]
                            i=row["bot"].split("_")[1]
                            path=market+"bots/"+row["uid"]+"/"+row["bot"]
                            detail=request(path+"?refresh=1")
                            assert detail["package"]["guide"].endswith(label+"规则"+i+"批次3")
                            assert len(detail["state"]["trades"])==3
                            history=request(path+"/history?refresh=1")["items"]
                            assert [x["seq"] for x in history]==[3,2,1]
                            assert len({x["version"] for x in history})==3
                            for x in history:
                                n=x["seq"]
                                assert x["model"]=="model"+i and x["modelTokens"]==n*10
                                assert x["positions"][0]["shares"]==100*n
                                assert x["research"][0]["name"]==label+"调研"+i+"批次"+str(n)
                                assert len(x["trades"])==1
                                revision=request(path+"/"+x["version"]+"?refresh=1")
                                assert revision["package"]["guide"].endswith(label+"规则"+i+"批次"+str(n))
                        print(stage, len(page["bots"]), "bots,", page["cursor"], "events verified",flush=True)
            base=Path(tmp)/"viewer"
            db_path=base/"user-data/secrets/market/outbox.sqlite"
            assert db_path.is_file()
            with closing(sqlite3.connect(db_path)) as db, db:
                assert db.execute("UPDATE cache SET payload='{' WHERE path=?",("listing:"+endpoint,)).rowcount==1
                assert db.execute("UPDATE public_cache SET payload='null' WHERE endpoint=?",(endpoint,)).rowcount>=60
            expected={(row["uid"],row["bot"]) for row in page["bots"]}
            with profile(base,endpoint,resume_bots=expected) as viewer:
                market=viewer+"/api/chivesmcp/market/"
                assert request(market+"status")["uid"]==viewer_id
                restored=request(market+"bots")
                assert restored["bots"]==page["bots"] and not restored.get("offline")
                for row in restored["bots"]:
                    key="bots/"+row["uid"]+"/"+row["bot"]
                    current=request(market+key)
                    original=request(endpoint+"/v1/"+key)
                    for field in ("state","package","summary","versions"):
                        assert current[field]==original[field]
                    assert request(market+key+"/history")["items"]==request(endpoint+"/v1/"+key+"/history")["items"]
                print("Damaged listing and detail caches restored after restart for all 12 bots")
                if python:=os.environ.get("CHIVES_TEST_BROWSER_PYTHON"):
                    subprocess.run([python,"-B",__file__,"browser",viewer,*owners],check=True,timeout=45)
        finally:
            hub.shutdown()
            thread.join()


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    if sys.argv[1:2]==["browser"]:
        browser_check(sys.argv[2],dict(zip(sys.argv[3:],("before","after"),strict=True)))
    else:
        verify()
