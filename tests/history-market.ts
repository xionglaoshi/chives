import {strict as assert} from 'node:assert';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MarketSync} from '../apps/server/src/market-sync.js';
import {execute,type FundDay} from '../apps/server/src/strategies/fund.js';
import {packageFixture} from '../apps/server/test/hub-fixture.js';
import {fixtureBook} from '../apps/server/test/fund-fixtures.js';
import {providers,freeSources,providerSpecs} from '../apps/server/src/settings/data-providers.js';
const [gateway,hub]=process.argv.slice(2).map(Number);
assert.ok(gateway&&hub&&hub!==18973);
const offline=process.argv.includes('--offline');
if(offline)assert.ok(hub>0);
const validation=process.env.CHIVESMCP_VALIDATION_TOKEN;
if(hub===-1)assert.ok(validation&&process.env.CHIVESMCP_HOME);
const endpoint=hub===-1?'https://150.158.11.154/chivesmcp-validation':'http://127.0.0.1:'+hub;
const dir=mkdtempSync(join(tmpdir(),'chivesmcp-replay-'));
const api=async(path:string)=>{const r=await fetch(endpoint+path,{headers:hub===-1?{'X-Chives-Validation':validation!}:{}});assert.ok(r.ok);return r.json()};
assert.equal(providers.length,32);
assert.equal(freeSources.length,38);
assert.equal(new Set(providers.map(p=>p.id)).size,32);
for(const provider of providers){
 if(provider.access==='key')assert.throws(()=>providerSpecs(provider,''));
 const routes=providerSpecs(provider,provider.access==='key'?'placeholder_for_local_check':undefined);
 assert.ok(routes.length);
}
const code='600519.SH',name='贵州茅台';
const resp=await fetch('http://127.0.0.1:'+gateway+'/v1/call',{method:'POST',headers:{'content-type':'application/json'},
 body:JSON.stringify({tool:'market_bars',args:{code,interval:'1d',adjust:'none',start:'2025-03-31',end:'2025-04-10',limit:10}})});
const result=await resp.json();
assert.equal(result.status,'ok');
const bars=result.data.bars as {time:string;open:number;close:number;volume_shares:number}[];
assert.equal(bars.length,8);
const expected=new Map<string,number>();
for(const index of [1,2]){
 const pkg=packageFixture(), bot=pkg.id;
 let day:FundDay={date:'',generated:'',cash:1_000_000,equity:1_000_000,pending:[],trades:[],positions:[],gaps:[],omissions:[],evidence:[],review:[],snapshot:'',previous:''};
 const trades:FundDay['trades']=[];
 const curve:{date:string;equity:number}[]=[];
 // The opening book and the plan are synthetic. Only OHLC and volume come from market_bars.
 const account={report:()=>({initial:1_000_000,last:day,trades:[...trades].reverse(),curve,status:'operating'})};
 const identity={id:bot,ownerId:'',name:pkg.name};
 const open=(address:string)=>new MarketSync(join(dir,String(index)),()=>[{fund:{identity,revisions:{active:()=>pkg}},account,model:'test-host',modelTokens:100}] as any,address);
 const onlineFetch=globalThis.fetch;
 if(offline)globalThis.fetch=(url,init)=>String(url).startsWith(endpoint+'/')
    ?Promise.reject(Error('simulated outage')):onlineFetch(url,init);
 let market=open(endpoint);
 identity.ownerId=market.uid;
 const url='/v1/bots/'+identity.ownerId+'/'+bot;
 try{
   for(let i=1;i<bars.length;i++){
    const bar=bars[i]!,prev=bars[i-1]!,now=new Date(bar.time+'T09:31:00+08:00');
    const side=i===index?'买入':i===6?'卖出':undefined;
    day={...day,date:bar.time,trades:[],pending:side?[{code,name,side,signal:prev.time,budget:300_000,reason:'回放'}]:[],evidence:[{code,name,privateMemo:'SECRET_TEST_MARKER'}] as any};
    execute(day,prev.time,[{code,price:bar.open,prev_close:prev.close,limit_up:Math.round(prev.close*110)/100,limit_down:Math.round(prev.close*90)/100,
      quote_time:now.toISOString(),volume_shares:bar.volume_shares,order_book:fixtureBook(bar.open)}],now,true);
    if(side)assert.ok(day.trades[0]?.shares,day.trades[0]?.status);
    trades.push(...day.trades);
    for(const p of day.positions)p.close=bar.close;
    day.equity=Math.round((day.cash+day.positions.reduce((sum,p)=>sum+p.shares*p.close,0))*100)/100;
    curve.push({date:bar.time,equity:day.equity});
    if(i===4){pkg.release='1.0.1';pkg.guide+='\n测试换版后保留原有交易和持仓。'}
    if(i===3&&index===1){
      const sample={code,quote_time:now.toISOString(),price:11,limit_up:11};
      market.observe(now,[sample,sample]); // Explicitly synthetic, for deduplication only.
    }
    if(offline&&i===7){
      await market.close();
      globalThis.fetch=onlineFetch;
      market=open(endpoint);
      assert.equal(market.uid,identity.ownerId);
    }
    market.capture();await market.flush();
    if(offline&&i<7){
      assert.equal(market.status().pending,i);
      continue;
    }
    assert.equal(market.status().pending,0,JSON.stringify(market.status()));
    const d=await api(url);
    const history=await api(url+'/history');
    assert.equal(history.items[0].seq,d.summary.seq);
    if(offline){
      assert.deepEqual(history.items.map((x:any)=>x.seq),[7,6,5,4,3,2,1]);
      assert.deepEqual(history.items.flatMap((x:any)=>x.trades).map((t:any)=>t.side),['卖出','买入']);
      assert.equal(history.items[3].version,d.versions[1].version);
      assert.equal(history.items[4].version,d.versions[0].version);
      assert.deepEqual(history.items.map((x:any)=>x.equity).reverse(),curve.map(x=>x.equity));
    }
    assert.equal(history.items[0].modelTokens,100);
    assert.equal(history.items[0].equity,day.equity);
    assert.equal(history.items[0].research[0].code,code);
    assert.equal(history.items[0].positions.length,day.positions.length);
    assert.equal(JSON.stringify(history).includes('SECRET_TEST_MARKER'),false);
    assert.equal(d.state.trades.length,trades.length);
    assert.equal(d.state.positions.length,day.positions.length);
    assert.equal(d.state.research[0].code,code);
    assert.equal(d.state.equity,day.equity);
    assert.equal(d.state.modelTokens,100);
    assert.equal(d.versions.length,i>=4?2:1);
    assert.equal(JSON.stringify(d).includes('SECRET_TEST_MARKER'),false);
   }
   const signature=JSON.stringify(day);
   const score=curve.at(-1)!.equity/curve.at(-6)!.equity-1;
   const row=(await api('/v1/rankings')).bots.find((v:{uid:string})=>v.uid===identity.ownerId);
   assert.ok(Math.abs(row.return5-score)<1e-8);
   assert.equal(row.hits,index===1?1:0);
   assert.equal(JSON.stringify(day),signature);
   expected.set(market.uid,score);
   console.log({offline,index,opening:trades[0]!.price,sale:trades[1]!.price,days:curve.length,return5:row.return5,simulatedHits:row.hits});
 }finally{globalThis.fetch=onlineFetch;await market.close();}
}
assert.equal(expected.size,2);
rmSync(dir,{recursive:true,force:true});
console.log('verified local source definitions, two account ledgers, all seven daily acknowledgements per account, rankings, revisions and privacy');
