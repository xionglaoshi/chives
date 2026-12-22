// Incremental local receipt importer. Only this process builds the UI snapshot.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readdirSync,readFileSync,statSync,openSync,readSync,closeSync,renameSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {zstdDecompressSync} from 'node:zlib';
const [data,home]=process.argv.slice(2);
if(!data||!home)throw Error('data and dsh home required');
const dir=join(data,'billing');mkdirSync(dir,{recursive:true,mode:0o700});
const ledger=new DatabaseSync(join(dir,'receipts.sqlite'));ledger.exec(`
 PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000;
 CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY, src TEXT, session TEXT, bot TEXT, model TEXT, started INTEGER, at INTEGER, state TEXT, tokens INTEGER);
 CREATE INDEX IF NOT EXISTS calls_sessions ON calls(session,src);
 CREATE TABLE IF NOT EXISTS monitored(session TEXT PRIMARY KEY, since INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS cursors(file TEXT PRIMARY KEY, ino TEXT, pos INTEGER, session TEXT, bot TEXT);
 CREATE TABLE IF NOT EXISTS publication(id INTEGER PRIMARY KEY, signature TEXT);
`);
// Older checkpoints predate recovery of failed historical model attempts.
if(!ledger.prepare('PRAGMA table_info(cursors)').all().some(c=>c.name==='model')){
 ledger.exec("BEGIN IMMEDIATE; ALTER TABLE cursors ADD COLUMN model TEXT; UPDATE cursors SET pos=0 WHERE file LIKE '%.zstd'; COMMIT");
}
const put=ledger.prepare('INSERT INTO calls VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,state=excluded.state,tokens=excluded.tokens,model=excluded.model WHERE calls.state IN (\'pending\',\'interrupted\') AND excluded.state<>\'pending\'');
const mark=ledger.prepare('INSERT INTO monitored VALUES(?,?) ON CONFLICT(session) DO UPDATE SET since=min(monitored.since,excluded.since) WHERE excluded.since<monitored.since');
const get=ledger.prepare('SELECT * FROM cursors WHERE file=?'),save=ledger.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?,?,?,?,?)');
const bots=['ceo','cef','cio','hqr','cro','analyst','mmo'];let changed=false,issues=0;const dayKey=at=>new Date(at+28800000).toISOString().slice(0,10);
function files(path){try{return readdirSync(path,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return [];throw e;}}
const taskBots=new Map();
if(existsSync(join(data,'chives.sqlite'))){const db=new DatabaseSync(join(data,'chives.sqlite'),{readOnly:true});try{for(const r of db.prepare('SELECT DISTINCT harness_session_id,bot_id FROM tasks WHERE harness_session_id IS NOT NULL').all())taskBots.set(r.harness_session_id,r.bot_id);}finally{db.close();}}
function add(id,src,session,bot,model,start,at,state,tokens){
 if(!Number.isSafeInteger(at)||at<=0||at>Date.now()+86400000||!id)throw Error('invalid receipt');
 changed=!!put.run(id,src,session??'',bot||'unassigned',model||'未报告模型',start,at,state,tokens).changes||changed;
}
function ingest(file,kind,fallback){
 const st=statSync(file),c=get.get(file);
 let offset=c&&String(st.ino)===c.ino&&st.size>=c.pos?c.pos:0,session=offset?c.session:'',bot=offset?c.bot:fallback,routeModel=offset?c.model:null;
 if(offset===st.size)return;
 const fd=openSync(file,'r');let buf;try{const size=st.size-offset;buf=Buffer.allocUnsafe(size);let n=0;while(n<size){const r=readSync(fd,buf,n,size-n,offset+n);if(!r)break;n+=r;}buf=buf.subarray(0,n);}finally{closeSync(fd);}
 let i=0;
 function row(v){
   if(kind==='direct'){
     if(!['pending','known','unknown'].includes(v.state)||typeof v.id!=='string')throw Error('invalid receipt');
     if(v.ordinary&&v.session)changed=!!mark.run(v.session,v.started).changes||changed;
     const measured=Number.isSafeInteger(v.tokens)&&v.tokens>=0;
     add('call/'+v.id,'live',v.session,v.bot,v.model,v.started,v.at,v.state==='known'&&!measured?'unknown':v.state,measured?v.tokens:null);
   }else if(v.type==='session'){session=v.id;bot=taskBots.get(session)??fallback;}
   else if(v.type==='request/context'){routeModel=v.data?.model??routeModel;}
   else if(v.type==='request/header'){routeModel=v.data?.header?.config?.model??routeModel;}
   else if(v.type==='assistant/attempt'&&session){
     add('attempt/'+session+'/'+v.seq,'journal',session,bot,routeModel,v.time,v.time,'unknown',null);
   }else if(v.type==='assistant/message'){
     const m=v.data?.message,s=m?.source;if(s?.kind!=='model')return;
     const u=v.data.usage,t=u?.totalTokens,model=s.replayState?.response?.responseModel||s.model||'未报告模型';
     const upstream=s.replayState?.response?.responseId;
     const id=upstream?'response/'+s.provider+'/'+upstream:'message/'+(m.id||session+'/'+v.seq);
     const measured=Number.isSafeInteger(t)&&t>0;
     add(id,'journal',session,bot,model,v.time,v.time,measured?'known':'unknown',measured?t:null);
   }
 }
 while(i<buf.length){
   if(kind==='direct'){const j=buf.indexOf(10,i);if(j<0)break;row(JSON.parse(buf.toString('utf8',i,j)));i=j+1;}
   else{
     // Each kernel append is a complete zstd frame containing newline-terminated events.
     let r;try{r=zstdDecompressSync(buf.subarray(i),{info:true,maxOutputLength:256*1024*1024});}
     catch{issues++;break;}
     const n=r.engine.bytesWritten;if(!n)throw Error('invalid session frame');
     for(const line of r.buffer.toString('utf8').split('\n'))if(line)row(JSON.parse(line));i+=n;
   }
 }
 save.run(file,String(st.ino),offset+i,session,bot??'unassigned',routeModel);
}
function safe(file,kind,bot){try{ingest(file,kind,bot);}catch{issues++;}}
const out=join(dir,'usage-summary.json'),now=Date.now(),today=dayKey(now);
ledger.exec('BEGIN IMMEDIATE');
try{
 const inbox=join(dir,'receipts');for(const e of files(inbox))if(e.isFile()&&e.name.endsWith('.jsonl'))safe(join(inbox,e.name),'direct','unassigned');
 const sessions=join(home,'sessions');for(const g of files(sessions))if(g.isDirectory()){
  const bot=bots.find(id=>g.name.endsWith('-bots-'+id+'--'))??'unassigned';
  for(const d of files(join(sessions,g.name)))if(d.isDirectory()){
   const file=join(sessions,g.name,d.name,'session.v4.jsonl.zstd');if(existsSync(file))safe(file,'journal',bot);
  }
 }
 changed=!!ledger.prepare("UPDATE calls SET state='interrupted' WHERE state='pending' AND started<?").run(now-24*3600000).changes||changed;
 const stamp=today+'/'+issues;
 // Never advance ingestion checkpoints past an unpublished snapshot.
 if(changed||process.argv.includes('--rebuild')||!existsSync(out)||ledger.prepare('SELECT signature FROM publication WHERE id=1').get()?.signature!==stamp){
  const rows=ledger.prepare(`SELECT strftime('%Y-%m-%dT%H',at/1000,'unixepoch','+8 hours') AS hour,bot,model,
   count(*) AS calls,sum(coalesce(tokens,0)) AS tokens,sum(state IN ('unknown','interrupted')) AS unknown,sum(state='pending') AS pending
   FROM calls c WHERE src!='journal' OR NOT EXISTS(SELECT 1 FROM monitored m WHERE m.session=c.session AND c.at>=m.since)
   GROUP BY hour,bot,model ORDER BY hour`).all();
  const periods={day:{},week:{},month:{}},models=new Set(),rate=100000;
  function periodKeys(date){const t=new Date(date+'T00:00:00Z');t.setUTCDate(t.getUTCDate()-(t.getUTCDay()+6)%7);return {day:date,week:t.toISOString().slice(0,10),month:date.slice(0,7)+'-01'};}
  const zero=()=>({tokens:0,coins:0,calls:0,unknown:0,pending:0});
  function agg(o,r){for(const k of ['tokens','calls','unknown','pending'])o[k]+=r[k];o.coins=o.tokens/rate;}
  function makeView(){return {...zero(),bots:Object.assign(Object.create(null),Object.fromEntries(bots.map(b=>[b,zero()]))),buckets:{}};}
  for(const [s,k] of Object.entries(periodKeys(today)))periods[s][k]={all:makeView(),models:Object.create(null)};
  for(const r of rows){models.add(r.model);const date=r.hour.slice(0,10);for(const [scope,key] of Object.entries(periodKeys(date))){
   const p=periods[scope][key]??={all:makeView(),models:Object.create(null)};
   for(const v of [p.all,p.models[r.model]??=makeView()]){
    agg(v,r);agg(v.bots[r.bot]??=zero(),r);
    const bucket=v.buckets[scope==='day'?r.hour.slice(-2):date]??={...zero(),models:Object.create(null)};
    agg(bucket,r);agg(bucket.models[r.model]??=zero(),r);
   }
  }}
  const doc={schemaVersion:1,updatedAt:new Date().toISOString(),timezone:'Asia/Shanghai',rate,issues,firstDay:rows[0]?.hour.slice(0,10)??null,models:[...models].sort(),bots,periods};
  const tmp=out+'.'+randomUUID()+'.tmp';try{writeFileSync(tmp,JSON.stringify(doc),{mode:0o600});renameSync(tmp,out);}finally{rmSync(tmp,{force:true});}
  ledger.prepare('INSERT OR REPLACE INTO publication VALUES(1,?)').run(stamp);
 }
 ledger.exec('COMMIT');
}catch(e){ledger.exec('ROLLBACK');throw e;}finally{ledger.close();}
