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
import {review} from '../apps/server/src/reasoning/review.ts';
const worker=new Researcher(journal,tools,call,root,()=>profiles,id=>registry.roleText(id));
const db=store.db;
db.exec('CREATE TABLE IF NOT EXISTS replay_audit(id TEXT PRIMARY KEY,day TEXT,owner TEXT,data TEXT,reason TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS replay_approvals(id TEXT PRIMARY KEY,day TEXT,owner TEXT,data TEXT)');
try{
 for(let d=0;d<14;d++){
 const now=new Date(Date.UTC(2026,10,21+d)),day=now.toISOString().slice(0,10);
 for(let attempt=0;attempt<=10;attempt++){
 const prior=db.prepare('SELECT * FROM replay_approvals WHERE day<=? ORDER BY rowid').all(day);
 const history=prior.map(x=>JSON.parse(String(x.data)).decision as string);
 const need=meetingSeats.filter(o=>prior.filter(x=>x.day===day&&x.owner===o).length<3);
 console.log(day,attempt,need,prior.length);
 if(!need.length)break;
 if(attempt===10)throw Error('需检查不足岗位');
 const cached=db.prepare("SELECT result FROM reasoning_cases WHERE phase='ready' AND updated=? AND id NOT IN (SELECT id FROM replay_approvals) AND id NOT IN (SELECT id FROM replay_audit) ORDER BY rowid LIMIT 30").all(now.toISOString()).map(x=>JSON.parse(String(x.result))); const rows=cached.length?cached:(await Promise.all(need.map(async o=>{
 try{const veto=db.prepare("SELECT e.data FROM reasoning_events e JOIN reasoning_cases c ON c.id=e.case_id WHERE c.owner=? AND e.kind='archived' ORDER BY e.seq DESC LIMIT 8").all(o);
 return await worker.batch(o,now,[...history,'重新选题轮次'+attempt,'结合以下退回理由改选不同问题：'+JSON.stringify(veto)],[],{attempt,context:o==='mmo'?monitored(now):{}},5);}
 catch(e){console.error(o,String(e).slice(0,300));return [];}
 }))).flat();
 if(!rows.length)continue;
 try{
 const reasons=new Map<string,string>();const passed=await review(call,rows,history,reasons);
 for(const r of rows){
 const p=passed.find(x=>x.id===r.id);
 if(p&&Number(db.prepare('SELECT count(*) n FROM replay_approvals WHERE day=? AND owner=?').get(day,r.owner)?.n)<5)
 db.prepare('INSERT INTO replay_approvals VALUES(?,?,?,?)').run(r.id,day,r.owner,JSON.stringify(p));
 else journal.move(r.id,'ready','archived',now,{reason:reasons.get(r.id)??'审核未入选'});
 }
 console.log('审核',passed.length,rows.length);
 }catch(e){console.error(String(e).slice(0,500));}
 }
 }
}finally{tools.close();store.close();}
