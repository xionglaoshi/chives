import {strict as assert} from 'node:assert';
import {join} from 'node:path';
import {realpathSync,mkdtempSync} from 'node:fs';
import {ThinkingEngine,roles} from '../apps/server/src/inspiration/service.ts';
import {Store} from '../apps/server/src/store/index.ts';
import {EventBus} from '../apps/server/src/events/index.ts';
import {NotificationService} from '../apps/server/src/notifications/service.ts';
import {listAdvice} from '../apps/server/src/notifications/advice.ts';
import {watchInboxUnread} from '../apps/server/src/watches/inbox.ts';
const dir=realpathSync(process.argv[2]!);
assert(!dir.startsWith(realpathSync(process.cwd()))&&dir.includes('/思考引擎回放-'));
const target=mkdtempSync(join(dir,'scheduled-'));
console.log(target);
const store=Store.open(target),db=store.db,bus=new EventBus();
db.prepare('ATTACH DATABASE ? AS source').run('file:'+join(dir,'chives.sqlite')+'?mode=ro');
let now=new Date();
const notifications=new NotificationService({store,bus,now:()=>now});
const create=()=>new ThinkingEngine({repo:process.cwd(),cache:join(process.cwd(),'public-data/mechanical-cache'),store,bus,notifications,
 now:()=>now,active:()=>true,persona:()=>'',brief:async()=>{throw Error('缺少研究');},call:async()=>{throw Error('禁止临时补写');}});
create();
try{
 const unique=new Set<string>();
 let total=0;
 for(let d=0;d<14;d++){
  const day=new Date(Date.UTC(2026,10,21+d)).toISOString().slice(0,10);
  const groups=roles.map(owner=>db.prepare("SELECT data FROM source.replay_audit WHERE day=? AND owner=? AND reason='' ORDER BY rowid").all(day,owner).map(r=>JSON.parse(String(r.data))));
  if(groups.some(g=>g.length<3)){console.log('未达标',day,groups.map(g=>g.length));process.exitCode=1;break;}
  for(const group of groups){
   assert(group.length<=5);
   group.sort((a,b)=>b.scores.reduce((x:number,y:number)=>x+y,0)-a.scores.reduce((x:number,y:number)=>x+y,0));
   // Historical research is simulated at 08:00. No later evidence is assumed.
   group.splice(3);
   for(const p of group){
    for(const key of [p.body,p.title,p.decision]){assert(!unique.has(key),key);unique.add(key);}
    assert(p.receipt.result.asOf<day);
    const at=day+'T00:00:00.000Z';
    db.prepare(`INSERT INTO reasoning_cases(id,owner,assignment,facts,phase,updated,result)
      SELECT id,owner,assignment,facts,'ready',?,result FROM source.reasoning_cases WHERE id=? AND owner=?`).run(at,p.id,p.owner);
    db.prepare(`INSERT OR IGNORE INTO reasoning_facts SELECT f.* FROM source.reasoning_facts f
      JOIN reasoning_cases c ON c.id=? JOIN json_each(c.facts) j ON j.value=f.id WHERE f.visible<=?`).run(p.id,at);
    db.prepare(`INSERT INTO reasoning_events(case_id,at,kind,data) SELECT case_id,at,kind,data FROM source.reasoning_events WHERE case_id=? AND at<=? AND kind!='submitted'`).run(p.id,at);
    assert(db.prepare("SELECT 1 FROM reasoning_events WHERE case_id=? AND kind='tool' AND data=?").get(p.id,JSON.stringify(p.receipt)));
    assert.equal(db.prepare("SELECT count(*) n FROM reasoning_cases c,json_each(c.facts) j WHERE c.id=? AND j.value NOT IN (SELECT id FROM reasoning_facts)").get(p.id)?.n,0);
    create().enqueue(p,new Date(at));
    assert(p.scores.reduce((a:number,b:number)=>a+b,0)>=75);
   }
  }
  for(const [i,hour] of [8,11,15].entries()){
   now=new Date(day+'T'+String(hour).padStart(2,'0')+':00:00+08:00');
   await create().tick();await create().tick();
   for(const group of groups){
    const item=group[i];if(!item)continue;
    const row=db.prepare(`SELECT c.message,m.content,n.id FROM reasoning_cases c JOIN messages m ON m.id=c.message
     JOIN notifications n ON n.message_id=m.id JOIN inspiration_log l ON l.id=m.id
     WHERE c.id=? AND c.phase='submitted' AND n.bot_id=? AND n.inbox_kind='inspiration' AND l.at=?`).get(item.id,item.owner,now.toISOString());
    assert.equal(row?.content,item.body);
    assert(listAdvice(store,item.owner,500,now).entries.some(x=>x.messageId===row?.message));total++;
   }
  }
  console.log(day,groups.map(g=>g.length),total);
 }
 assert.equal(watchInboxUnread(db),0);
 assert.equal(db.prepare('SELECT count(*) n FROM inspiration_log').get()?.n,total);
}finally{store.close();}
