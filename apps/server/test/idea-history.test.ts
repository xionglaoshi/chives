import {CardPublisher} from '../src/ideas/publication.js';
import {fundStrategySchema} from '../src/strategies/catalog.js';
import {vi} from 'vitest';
import {mkdirSync,copyFileSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {WaveFund} from '../src/strategies/fund.js';
import {optimizationEvidence} from '../src/strategies/fund-optimization.js';
import {tradingRule} from '../src/ideas/strict.js';
import {IdeaWatch} from '../src/ideas/watch.js';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {resolve} from 'node:path';
import {Research} from '../src/ideas/research.js';
import {Trials} from '../src/ideas/trials.js';

it.skipIf(!process.env.CHIVES_IDEA_HISTORY)('reads historical bars locally without sending future data in a quiz',async()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON');
 try{
 const research=new Research(db);
 const trials=new Trials(db,resolve('../..'),process.env.CHIVES_IDEA_HISTORY!,()=> '2026-12-22',resolve('../../user-data/fund-opening-evidence'));
 const quote='我关注收盘突破前20日最高价且成交量超过前五日均量的股票。';
 const ask=async()=>JSON.stringify([{quote,role:'作者',kind:'选股',interpretation:'放量突破',questions:['多少倍？']}]);
 const draft=await research.handle('a',{action:'import',source:{title:'历史测试',text:quote}},ask);
 if(!('id' in draft))throw Error();
 const id=draft.id;
 await research.handle('a',{action:'extract',id,revision:1,allowHost:true},ask);
 const params={action:'trial',id,revision:2,confirmed:true,settings:{start:'2024-01-01',end:'2025-12-31',
 codes:['600519.SH','000001.SZ','000333.SZ','600036.SH'],window:5,claim:0,
 rule:{metric:'prior_high',period:20,compare:'gt',filter:'volume_ratio',length:5,op:'gte',threshold:1.5}}};
 const first=await trials.handle('a',params);
 if(!('samples' in first))throw Error();
 expect(first.samples).toHaveLength(3);
 expect(JSON.stringify(first.samples)).not.toMatch(/change|date|code|entry|exit|status|passed|selected|reason/);
 expect(await trials.handle('a',{action:'practice',id,trial:first.trial})).toEqual(first);
 for(const sample of first.samples){
   for(const input of [...sample.base,...sample.filters])expect(Object.keys(input).sort()).toEqual(['limit','value']);
 }
 const read={action:'reveal',id,trial:first.trial};
 await expect(trials.handle('b',read)).rejects.toMatchObject({status:404});
 await expect(trials.handle('a',{...read,action:'explain',code:'600519.SH',date:'2024-01-02'})).rejects.toMatchObject({status:409});
 const mark={...read,action:'bookmark',code:'600519.SH',date:'2024-01-02',save:true};
 await expect(trials.handle('a',mark)).rejects.toMatchObject({status:409});
 const result=await trials.handle('a',read);
 await expect(trials.handle('b',mark)).rejects.toMatchObject({status:404});
 await trials.handle('a',mark);
 await trials.handle('a',mark);
 expect(await trials.handle('a',read)).toMatchObject({marks:[{date:mark.date,code:mark.code}]});
 await trials.handle('a',{...mark,save:false});
 expect(await trials.handle('a',read)).toMatchObject({marks:[]});
 if(!('summary' in result))throw Error();
 if(process.env.CHIVES_IDEA_REFERENCE==="2025")expect(result.summary).toMatchObject({all:{count:69},included:{count:33,up:11},excluded:{count:36,up:21}});
 expect(result.checked).toBeGreaterThan(0);
 const replay={...read,action:'estimate',params:{maxSinglePct:10,maxTotalPct:30,maxPositions:3,fixedAllocationPct:8,exitDays:10,slippage:5}};
 const ledgers=await trials.handle('a',replay);
 if(!('filtered' in ledgers))throw Error();
 expect(()=>trials.seed('b',first.trial,ledgers.digest)).toThrow();
 expect(trials.seed('a',first.trial,ledgers.digest)).toMatchObject({execution:{fixedAllocationPct:8,allowCodes:[...params.settings.codes].sort()},mechanical:{metrics:{exit_line:{sessions:10}}}});
 const link={trial:first.trial,digest:ledgers.digest};
 const target={author:'a',bot:'test_fund',version:'1'.repeat(64)};
 const send=vi.fn(async()=>({recorded:link.digest}));
 const reopen=()=>new CardPublisher(db,trials,{uid:'a',ideaCard:send},()=>link);
 const sender=reopen();
 expect(()=>sender.publish({...target,author:'b'},link)).toThrow();
 expect(send).not.toHaveBeenCalled();
 send.mockRejectedValueOnce(Error('offline'));
 expect(await sender.publish(target,link)).toBe('queued');
 expect(reopen().status(target)).toBe('queued');
 const connected=reopen();
 await Promise.all([connected.retry(),connected.retry()]);
 expect(send).toHaveBeenCalledTimes(2);
 expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
 expect(connected.status(target)).toBe('confirmed');
 send.mockRejectedValueOnce(Error('同步未成功 · HTTP 403'));
 const refused={...target,version:'2'.repeat(64)};
 expect(await sender.publish(refused,link)).toBe('rejected');
 await reopen().retry();
 expect(send).toHaveBeenCalledTimes(3);
 send.mockResolvedValueOnce({recorded:'other'});
 expect(await sender.publish(refused,link)).toBe('rejected');
 send.mockRejectedValueOnce(Error('offline'));
 expect(await sender.publish(refused,link)).toBe('queued');
 sender.cancel(refused);
 await reopen().retry();
 expect(send).toHaveBeenCalledTimes(5);
 expect(sender.status(refused)).toBeUndefined();
 const published=trials.card('a',link.trial,link.digest);
 const readBack=new CardPublisher(db,trials,{uid:'a',ideaCard:async()=>({card:published})},()=>link);
 send.mockRejectedValueOnce(Error('offline'));
 expect(await sender.publish(refused,link)).toBe('queued');
 const wrong=new CardPublisher(db,trials,{uid:'a',ideaCard:async()=>({card:{...published,window:20}})},()=>link);
 expect((await wrong.read(refused)).delivery).toBe('rejected');
 expect((await readBack.read(refused)).delivery).toBe('confirmed');
 await sender.retry();
 expect(send).toHaveBeenCalledTimes(6);
 const lateTarget={...target,version:'3'.repeat(64)};
 let rejectPost!:(reason:Error)=>void;
 send.mockImplementationOnce(()=>new Promise((_,reject)=>{rejectPost=reject;}));
 const post=sender.publish(lateTarget,link);
 expect((await readBack.read(lateTarget)).delivery).toBe('confirmed');
 rejectPost(Error('lost receipt'));
 expect(await post).toBe('confirmed');
 expect(await sender.publish(lateTarget,link)).toBe('confirmed');
 expect(send).toHaveBeenCalledTimes(7);
 const saved={...read,action:'book',digest:ledgers.digest};
 await expect(trials.handle('b',saved)).rejects.toMatchObject({status:404});
 expect(await trials.handle('a',saved)).toMatchObject({saved:{mode:'estimate',trial:first.trial}});
 expect(ledgers.filtered.complete).toBe(true);
 expect(ledgers.filtered.trades.some(t=>t.action==='卖出')).toBe(true);
 expect(await trials.handle('a',replay)).toEqual(ledgers);
 for(const account of [ledgers.filtered,ledgers.baseline]){
   const closed=account.trades.filter(t=>t.action==='卖出');
   expect(closed.length).toBeGreaterThan(0);
   for(const sale of closed){
     const info=sale.roundTrip!;
     const buy=account.trades.find(t=>t.action==='买入'&&t.code===sale.code&&t.date===info.bought)!;
     expect(buy.signal!<buy.date&&buy.date<=info.exitSignal&&info.exitSignal<sale.date).toBe(true);
     expect(info.exitClose).toBeLessThan(info.exitMean);
     expect(buy.shares).toBe(sale.shares);
     const adj=account.trades.filter(t=>t.code===sale.code&&t.date>buy.date&&t.date<=sale.date&&t.action==='复权估算')
       .reduce((sum,t)=>sum+Number(t.reason.split(' ')[1]),0);
     expect(info.net).toBeCloseTo((sale.price!-buy.price!)*buy.shares!+adj-buy.cost!-sale.cost!,2);
   }
   const quotes=new DatabaseSync(process.env.CHIVES_IDEA_HISTORY!,{readOnly:true});
   const quote=quotes.prepare('SELECT open,close,adj_factor FROM bars WHERE code=? AND date=?');
   const holdings=new Map<string,{shares:number;factor:number}>();
   let cash=1000000;
   try{for(const day of account.curve){
     for(const [code,pos] of holdings){
       const bar=quote.get(code,day.date)!;
       const adjustment=pos.shares*Number(bar.open)*(Number(bar.adj_factor)/pos.factor-1);
       cash+=Math.round(adjustment*100)/100;
       pos.factor=Number(bar.adj_factor);
     }
     for(const t of account.trades.filter(t=>t.date===day.date&&t.shares)){
       const bar=quote.get(t.code,day.date)!;
       const slip=(t.action==='买入'?1:-1)*replay.params.slippage/10000;
       expect(t.price).toEqual(Math.round(Number(bar.open)*(1+slip)*100)/100);
       if(t.action==='买入'){
         expect(holdings.has(t.code)).toBe(false);
         holdings.set(t.code,{shares:t.shares!,factor:Number(bar.adj_factor)});
       }else{
         expect(holdings.get(t.code)?.shares).toBe(t.shares);
         holdings.delete(t.code);
       }
       const gross=t.price!*t.shares!;
       const round=(v:number)=>Math.round((v+1e-9)*100)/100;
       const cost=Math.max(5,round(gross*.00025))+round(gross*.00001)+(t.action==='卖出'?round(gross*.0005):0);
       expect(t.cost).toBeCloseTo(cost,4);
       cash+=gross*(t.action==='买入'?-1:1)-cost;
     }
     expect(day.positions).toEqual(holdings.size);
     let equity=cash;
     for(const [code,pos] of holdings)equity+=pos.shares*Number(quote.get(code,day.date)!.close);
     expect(day.equity).toBeCloseTo(equity,2);
     expect(day.cash).toBeCloseTo(cash,2);
     expect(day.positions).toBeLessThanOrEqual(3);
   }}finally{quotes.close();}
 }
 if(process.env.CHIVES_IDEA_REFERENCE==='2025'){
   const audit={action:'intradayAudit',id,revision:2,code:'600050.SH',start:'2026-12-09',end:'2026-12-22'};
   await expect(trials.handle('b',audit)).rejects.toMatchObject({status:404});
   await expect(trials.handle('a',{...audit,end:'2026-12-23'})).rejects.toMatchObject({status:422});
   const {readOpeningEvidence}=await import('../src/strategies/opening-evidence.js');
   const snapshots=readOpeningEvidence(resolve('../../user-data/fund-opening-evidence'),'2026-12-15')
     .flatMap(row=>row.quotes).filter(q=>q.code===audit.code).map(q=>({...q,time:q.quote_time.slice(11,19)}));
   expect(snapshots.length).toBeGreaterThan(0);
   await expect(trials.handle('a',{...audit,raw:JSON.stringify({snapshots})})).rejects.toThrow(/不能用早盘/);
   await expect(trials.handle('a',{...audit,raw:'{'})).rejects.toThrow(/UTF-8 JSON/);
   const checked=await trials.handle('a',audit);
   if(!('pairs' in checked))throw Error();
   expect(checked.pairs).toHaveLength(10);
   expect(checked.pairs[2]).toMatchObject({day:'2026-12-11',exit:'2026-12-14',frames:0});
   expect(checked.pairs[4]!.bids).toBeGreaterThan(0);
   expect(checked.pairs[7]).toMatchObject({day:'2026-12-18',exit:'2026-12-21'});
   expect(checked.pairs.at(-1)!.exit).toBe('');
   for(const start of ['2026-12-15','2026-12-11']){
     const t=await trials.handle('a',{...params,settings:{...params.settings,start,end:'2026-12-21',codes:['600050.SH'],
       rule:{metric:'sma',period:1,compare:'gte',filter:'volume_ratio',length:5,op:'gte',threshold:0}}});
     if(!('samples' in t))throw Error();
     await trials.handle('a',{...read,trial:t.trial});
     async function parallelBooks(){
       const run=()=>trials.handle('a',{...replay,trial:t.trial,action:'strict'});
       if(start!=='2026-12-15')return run();
       const root=mkdtempSync(resolve(tmpdir(),'idea-parity-'));
       const original=WaveFund.prototype.tick;
       let first:WaveFund|undefined;
       let held=false;
       const fork=resolve(root,'held');
       mkdirSync(fork);
       const {exitDays,slippage,...execution}=replay.params;
       const previous=fundStrategySchema.parse({id:'idea',botId:'sim_fund',name:'回放组',title:'历史对照',summary:'历史价量',
         persona:'复核',rules:'量比',history:'本机日线',example:'中国联通',principle:'历史回放',
         sources:[{title:'上海证券交易所',url:'https://www.sse.com.cn/'}],cadence:'daily',execution,
         reviewFocus:{title:'价量',metrics:{price:'收盘',line:'均线',factor:'量比',exit_line:'退出线'}},
         mechanical:tradingRule({metric:'sma',period:1,compare:'gte',filter:'volume_ratio',length:5,op:'gte',threshold:0},exitDays,true)});
       const simulated=new WaveFund('',root,'sim_fund','idea',false,previous);
       simulated.change('clone',new Date(start+'T08:00:00+08:00'));
       const spy=vi.spyOn(WaveFund.prototype,'tick').mockImplementation(async function(this:WaveFund,...args:Parameters<WaveFund['tick']>){
         first??=this;
         await original.apply(this,args);
         if(first!==this)return;
         args[13]='live';
         await original.apply(simulated,args);
         const a=this.report(),b=simulated.report();
         // Each ledger creates independent UUIDs. Compare all economic fields.
         const economic=(v:unknown)=>JSON.parse(JSON.stringify(v, (k,x)=>k==='decisionId'?undefined:x));
         expect(economic(b.trades)).toEqual(economic(a.trades));
         expect(economic(b.last?.pending??[])).toEqual(economic(a.last?.pending??[]));
         expect(b.last?.equity).toEqual(a.last?.equity);
         if(!held&&b.last?.positions.length&&b.last.date==='2026-12-18'){
           const file=resolve(fork,'account.json');
           copyFileSync(resolve(root,'funds/sim_fund/account.json'),file);
           const prior=JSON.parse(readFileSync(file,'utf8')).state;
           if(prior.live||prior.closeRetry)return;
           const account=new WaveFund('',root,'sim_fund','idea',false,previous,prior.id,fork);
           const tighter={...previous,execution:{...execution,maxTotalPct:25}};
           account.activateRules(previous,tighter,'2026-12-21',prior.days.map((d:{date:string})=>d.date).concat('2026-12-21'),
             prior.days.at(-1).snapshot,new Date('2026-12-21T08:00:00+08:00'));
           const reopened=new WaveFund('',root,'sim_fund','idea',false,tighter,prior.id,fork);
           expect(reopened.historicalRules()).toEqual([previous]);
           expect(reopened.report().last?.positions).toEqual(b.last.positions);
           expect(JSON.parse(readFileSync(file,'utf8')).state.days).toEqual(prior.days);
           held=true;
         }
       });
       try{
         const books=await run();
         const path=resolve(root,'funds/sim_fund/account.json');
         const bytes=readFileSync(path,'utf8');
         const state=JSON.parse(bytes).state;
         expect(state.days).toHaveLength(5);
         const proof=optimizationEvidence(state.days,state.days.at(-1).closeReview.version);
         expect(proof).toMatchObject({from:start,through:'2026-12-21'});
         expect(simulated.optimizationEvidence()).toEqual(proof);
         expect(optimizationEvidence(state.days.slice(0,4),state.days.at(-1).closeReview.version)).toBeUndefined();
         expect(optimizationEvidence(state.days,'unrelated-version')).toBeUndefined();
         expect(readFileSync(path,'utf8')).toBe(bytes);
         const dates=state.days.map((d:{date:string})=>d.date).concat('2026-12-22');
         const activate=(maxTotalPct:number)=>simulated.activateRules(previous,{...previous,execution:{...execution,maxTotalPct}},
           '2026-12-22',dates,proof!.evidence,new Date('2026-12-22T08:00:00+08:00'));
         expect(()=>activate(31)).toThrow('固定版本');
         expect(readFileSync(path,'utf8')).toBe(bytes);
         activate(25);
         activate(25);
         const changed=JSON.parse(readFileSync(path,'utf8')).state;
         expect(changed.days).toEqual(state.days);
         expect(held).toBe(true);
         expect(changed.ruleTransitions).toHaveLength(1);
         expect(changed.ruleTransitions[0].previous).toEqual(previous);
         expect(simulated.optimizationEvidence()).toBeUndefined();
         return books;
       }finally{spy.mockRestore();rmSync(root,{recursive:true,force:true});}
     }
     const books=await parallelBooks();
     if(!('filtered' in books)||!('observations' in books.filtered))throw Error();
     const book=books.filtered;
     if(start==='2026-12-15'){
       expect(book.complete).toBe(true);
       expect(book.observations.map(o=>o.originalBuys+o.originalSells)).toEqual([1,1,1,1]);
       let cash=1e6;
       const round=(x:number)=>Math.round(x*100+1e-7)/100;
       for(const t of [...book.trades].reverse()){
         const gross=t.price!*t.shares;
         const cost=Math.max(5,round(gross*.00025))+round(gross*.00001)+(t.side==='卖出'?round(gross*.0005):0);
         expect(t.cost).toBeCloseTo(cost,4);
         cash+=gross*(t.side==='卖出'?1:-1)-cost;
       }
       expect(book.curve.at(-1)!.equity).toBeCloseTo(cash,2);
       expect(cash).toBeCloseTo(998322.59,2);
     }else{
       expect(book.complete).toBe(false);
       expect(book.metrics.cumulativeReturn).toBeNull();
       expect(book.observations[0]?.unquoted).toBe(1);
     }
   }
 }
 if(process.env.CHIVES_IDEA_REFERENCE==='2025'){
   const source=new DatabaseSync(process.env.CHIVES_IDEA_HISTORY!,{readOnly:true});
   const days=source.prepare("SELECT date FROM calendar WHERE date BETWEEN '2023-11-01' AND '2024-12-31' ORDER BY date").all().map(r=>String(r.date));
   source.close();
   const trigger=result.events.find(e=>e.selected&&e.change!=null)!;
   let end=days.indexOf(trigger.date);
   expect(end).toBeGreaterThan(0);
   const restart=()=>new IdeaWatch(db,resolve('../..'),process.env.CHIVES_IDEA_HISTORY!,()=>days.slice(0,end));
   const w=restart().handle('a',{action:'follow',trial:first.trial}).items[0]!;
   const list=()=>restart().handle('a',{action:'watchList'}).items;
   expect(restart().handle('b',{action:'watchList'}).items).toHaveLength(0);
   for(let j=0;j<6;j++){
     end++;
     await restart().tick('a');
     await restart().tick('a');
   }
   const notes=list()[0]!.notes.filter(n=>n.code===trigger.code);
   expect(notes.filter(n=>n.kind==='新触发')).toHaveLength(1);
   expect(notes.find(n=>n.kind==='到期回看')?.detail).toContain(trigger.change!.toFixed(2)+'%');
   restart().handle('a',{action:'watchEdit',watch:w.watch,label:'测试观察',enabled:false});
   end++;
   await restart().tick('a');
   expect(list()[0]!.cursor).toBe(days[end-2]);
   restart().handle('a',{action:'watchEdit',watch:w.watch,label:'测试观察',enabled:true});
   expect(list()[0]!.cursor).toBe(days[end-1]);
   restart().handle('a',{action:'unfollow',watch:w.watch});
   await restart().tick('a');
   expect(list()).toHaveLength(0);
   // Pause after the signal, resume after its deadline and restart twice.
   end=days.indexOf(trigger.date);
   const paused=restart().handle('a',{action:'follow',trial:first.trial}).items[0]!;
   end++;
   await restart().tick('a');
   const toggle=(enabled:boolean)=>restart().handle('a',{action:'watchEdit',watch:paused.watch,label:'跨期观察',enabled});
   toggle(false);
   end+=7;
   await restart().tick('a');
   expect(list()[0]!.notes.some(n=>n.kind==='到期回看')).toBe(false);
   toggle(true);
   await restart().tick('a');
   await restart().tick('a');
   const recovered=list()[0]!;
   expect(recovered.cursor).toBe(days[end-1]);
   expect(recovered.notes.filter(n=>n.code===trigger.code&&n.kind==='到期回看')).toEqual([
     expect.objectContaining({day:days[end-3],detail:expect.stringContaining(trigger.change!.toFixed(2)+'%')})]);
   expect(recovered.notes.filter(n=>n.day!==trigger.date&&n.kind!=='到期回看')).toHaveLength(0);
   restart().handle('a',{action:'unfollow',watch:paused.watch});
 }
 await expect(trials.handle('a',{...params,settings:{...params.settings,blind:true}})).rejects.toMatchObject({code:'idea_seen'});
 params.settings.rule.threshold=2;
 const revised=await trials.handle('a',params);
 if(!('samples' in revised))throw Error();
 const rerun=await trials.handle('a',{...read,trial:revised.trial});
 if(!('events' in rerun)||!('events' in result))throw Error();
 expect(result.inputDigest).toMatch(/^[0-9a-f]{64}$/);
 expect(rerun.inputDigest).toEqual(result.inputDigest);
 expect(rerun.events.filter(e=>e.selected).length).toBeLessThan(result.events.filter(e=>e.selected).length);
 const shorter=await trials.handle('a',{...params,settings:{...params.settings,window:1}});
 if(!('samples' in shorter))throw Error();
 const shortResult=await trials.handle('a',{...read,trial:shorter.trial});
 if(!('events' in shortResult))throw Error();
 expect(shortResult.inputDigest).not.toEqual(result.inputDigest);
 expect(await trials.handle('a',read)).toEqual({...result,books:[{digest:ledgers.digest,mode:'estimate',created:expect.any(String)}]});
 await research.handle('a',{action:'cancel',id,revision:2},ask);
 await expect(trials.handle('a',read)).rejects.toMatchObject({status:404});
 expect(sender.status(target)).toBeUndefined();
 expect(db.prepare('SELECT count(*) AS n FROM idea_books').get()?.n).toBe(0);
 }finally{db.close();}
},120000);

it.skipIf(!process.env.CHIVES_IDEA_HISTORY)('requires a finite ranking metric even in the unfiltered account',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
  const research=new Research(db);
  const trials=new Trials(db,resolve('../..'),process.env.CHIVES_IDEA_HISTORY!,()=> '2026-12-22',resolve('../../user-data/fund-opening-evidence'));
  const quote='收盘超过前两日最低价，比较量比。';
  const source=await research.handle('a',{action:'import',source:{title:'排序缺口',text:quote}},vi.fn());
  if(!('id' in source))throw Error();
  const {id}=source;
  await research.handle('a',{action:'revise',id,revision:1,claims:[{quote,role:'作者',kind:'选股',interpretation:quote,questions:[]}]},vi.fn());
  const settings={start:'2025-05-19',end:'2025-06-30',window:5,codes:['603014.SH'],claim:0,
   rule:{metric:'prior_low',period:2,compare:'gt',filter:'volume_ratio',length:20,op:'gte',threshold:1}};
  const r=await trials.handle('a',{action:'trial',id,revision:2,confirmed:true,settings});
  if(!('trial' in r))throw Error();
  const key={id,trial:r.trial};
  await trials.handle('a',{action:'reveal',...key});
  const books=await trials.handle('a',{action:'estimate',...key,params:{maxSinglePct:10,maxTotalPct:50,maxPositions:5,fixedAllocationPct:8,exitDays:3,slippage:5}});
  if(!('filtered' in books))throw Error();
  for(const account of [books.filtered,books.baseline]){
   expect(account.trades).toContainEqual(expect.objectContaining({action:'拒买',date:'2025-05-22',budget:0,reason:expect.stringContaining('排序')}));
   expect(account.trades.some(t=>t.date<'2025-06-17'&&['入选','买入'].includes(t.action))).toBe(false);
  }
  expect(books.baseline.trades.some(t=>t.action==='买入')).toBe(true);
 }finally{db.close();}
});
