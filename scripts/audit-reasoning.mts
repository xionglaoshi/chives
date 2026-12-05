import {join,resolve} from 'node:path';
import {Store} from '../apps/server/src/store/index.ts';
import {Researcher} from '../apps/server/src/reasoning/research.ts';
import {ReasoningJournal} from '../apps/server/src/reasoning/journal.ts';
import {ResearchTools} from '../apps/server/src/reasoning/tools.ts';
import {CodexSubscription} from '../apps/server/src/settings/codex-subscription.ts';
import {loadBots,buildCatalog} from '../apps/server/src/bots/index.ts';
import {BotEmployment} from '../apps/server/src/bots/employment.ts';
import {CustomBots} from '../apps/server/src/bots/custom.ts';
import {readFileSync} from 'node:fs';
import type {Seat} from '../apps/server/src/api/meeting.ts';
const root=process.cwd(),dir=resolve(process.argv[2]!);
if(dir.startsWith(root+'/')||!dir.includes('思考引擎回放-'))throw Error('需要隔离目录');
const store=Store.open(dir),journal=new ReasoningJournal(store.db),tools=new ResearchTools(join(root,'public-data/mechanical-cache'));
const registry=loadBots(join(root,'bots'),buildCatalog(root));
new CustomBots(store,registry);new BotEmployment(store,registry);
const meetingSeats=registry.active().map(b=>b.id) as Seat[];
if(process.env.CHIVES_EXPECT_ROSTER&&meetingSeats.slice().sort().join(",")!==process.env.CHIVES_EXPECT_ROSTER.split(",").sort().join(","))throw Error("隔离名册与验收名单不符");
const profiles=registry.active().map(({id,name,role})=>({id,name,role}));
const monitored=(at:Date)=>{
 const portfolio=join(root,'user-data/user/portfolio');
 const accounts=JSON.parse(readFileSync(join(portfolio,'holdings.json'),'utf8')).accounts;
 const positions=Object.values<any>(accounts).filter(a=>a.mode==='live'&&a.as_of<=at.toISOString().slice(0,10)).flatMap(a=>Object.values<any>(a.positions).filter(p=>+p.qty>0));
 const entries=JSON.parse(readFileSync(join(portfolio,'watchlist.json'),'utf8')).entries.filter((p:any)=>Date.parse(p.addedAt)<=+at);
 return {watchlist:[...positions,...entries].map(({code,name})=>({code,name}))};
};
const client=new CodexSubscription(dir,join(root,'user-data/dsh'));
const call:Think=async(owner,prompt,input)=>{
 for(let retry=0;;retry++){
 try{
 const r=await client.complete('gpt-6.2-sol',prompt+'\n在岗岗位与职责（仅供核对分工）：'+JSON.stringify(profiles),JSON.stringify(input),{reasoningEffort:'low'},owner);
 return JSON.parse(r.text.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));
 }catch(error){
  if(retry>=4)throw error;
  console.warn('模型请求重试',owner,retry+1);
  await new Promise(resolve=>setTimeout(resolve,5000*2**retry+Math.random()*2000));
 }
 }
};
import type {Think} from '../apps/server/src/reasoning/research.ts';
import {strict as assert} from 'node:assert';

import {review,audit,type Draft} from '../apps/server/src/reasoning/review.ts';
import {transaction} from '../apps/server/src/store/db.ts';
const db=store.db,worker=new Researcher(journal,tools,call,root,()=>profiles,id=>registry.roleText(id));
db.exec('CREATE TABLE IF NOT EXISTS replay_audit(id TEXT PRIMARY KEY,day TEXT,owner TEXT,data TEXT,reason TEXT)');
try{
 for(let d=0;d<14;d++){
  const now=new Date(Date.UTC(2026,10,21+d)),day=now.toISOString().slice(0,10);
  const sufficient=(table:string)=>meetingSeats.every(o=>Number(db.prepare('SELECT count(*) n FROM '+table+' WHERE day=? AND owner=?'+(table==='replay_audit'?" AND reason=''":'')).get(day,o)?.n)>=3);
  if(!sufficient('replay_approvals')){
   console.log('等待初审',day);
   if(process.env.CHIVES_WAIT_REPLAY!=='1')break;
   const deadline=Date.now()+3600000;
   while(!sufficient('replay_approvals')){
    if(Date.now()>deadline)throw Error('初审未完成 '+day);
    await new Promise(resolve=>setTimeout(resolve,15000));
   }
  }
  for(let attempt=0;attempt<12&&!sufficient('replay_audit');attempt++){
   const accepted=db.prepare("SELECT data FROM replay_audit WHERE reason='' AND day<=? ORDER BY rowid").all(day).map(r=>JSON.parse(String(r.data)) as Draft);
   const history=accepted.map(r=>r.owner+' '+r.title+' '+r.decision);
   let rows=db.prepare('SELECT data FROM replay_approvals WHERE day=? AND id NOT IN (SELECT id FROM replay_audit)').all(day).map(r=>JSON.parse(String(r.data)) as Draft);
   if(!rows.length){
    const shortage=meetingSeats.filter(o=>Number(db.prepare("SELECT count(*) n FROM replay_audit WHERE day=? AND owner=? AND reason=''").get(day,o)?.n)<3);
    const batches=await Promise.allSettled(shortage.map(async o=>{
     const veto=db.prepare("SELECT reason FROM replay_audit WHERE owner=? AND day=? AND reason!=''").all(o,day);
     return worker.batch(o,now,[...history,'请避开被退回的问题 '+JSON.stringify(veto)],[],{attempt,context:o==='mmo'?monitored(now):{},要求:'仅提交本岗有权负责的独立研究，避免相同数据补采与相同规则变体。总经理必须明确现有协作岗位及验收标准。'},4);
    }));
    const drafts=batches.flatMap((batch,i)=>{
     if(batch.status==='fulfilled')return batch.value;
     console.warn('补选失败',shortage[i],String(batch.reason).slice(0,240));return [];
    });
    if(!drafts.length)continue;
    rows=await review(call,drafts,history);
    if(!rows.length)continue;
   }
   for(const r of rows){
    assert.deepEqual(JSON.parse(JSON.stringify(tools.run(r.owner,r.receipt.query,now,r.owner==='mmo'?monitored(now).watchlist:undefined))),JSON.parse(JSON.stringify(r.receipt)));
    const events=db.prepare('SELECT kind,data FROM reasoning_events WHERE case_id=? ORDER BY seq').all(r.id);
    assert(events.some(e=>e.kind==='tool'&&e.data===JSON.stringify(r.receipt)));
    assert(events.some(e=>e.kind==='model'&&JSON.parse(String(e.data)).item?.body===r.body));
    assert(events.some(e=>e.kind==='model'&&JSON.parse(String(e.data)).request?.tool===r.receipt.query.tool));
   }
   const reject=await audit(call,rows,history);
   transaction(db,()=>{
    for(const [i,r] of rows.entries()){
     const count=Number(db.prepare("SELECT count(*) n FROM replay_audit WHERE day=? AND owner=? AND reason=''").get(day,r.owner)?.n);
     const reason=reject.find(v=>v.i===i)?.reason??(count>=5?'已满额':accepted.some(a=>a.decision===r.decision||a.title===r.title||a.body===r.body)?'同题':'');
     db.prepare('INSERT INTO replay_audit VALUES(?,?,?,?,?)').run(r.id,day,r.owner,JSON.stringify(r),reason);
     if(!reason)accepted.push(r);
    }
   });
   console.log(day,attempt,rows.length,reject.length,accepted.length);
  }
  assert(sufficient('replay_audit'),day);
 }
}finally{tools.close();store.close();}
