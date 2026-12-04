import {afterEach,beforeEach,expect,it} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,appendFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {zstdCompressSync} from 'node:zlib';
import {BillingService,providerTokens} from '../src/settings/billing.js';
const root=fileURLToPath(new URL('../../../',import.meta.url));
let dir:string,inbox:string,log:string,doc:string,journal:string;
const before=Date.parse('2026-02-28T15:59:59Z'),after=before+2000;
const sample=(id:string,at:number,state:string,tokens:number|null,extra:object={})=>({id,at,started:at,state,tokens,bot:'cio',model:'sample',...extra});
const put=(...rows:object[])=>appendFileSync(log,rows.map(x=>JSON.stringify(x)+'\n').join(''));
const frame=(...rows:object[])=>zstdCompressSync(Buffer.from(rows.map(x=>JSON.stringify(x)+'\n').join('')));
const msg=(id:string,time:number,tokens:number)=>({type:'assistant/message',time,data:{message:{id,source:{kind:'model',model:'sample'},content:'PRIVATE_PROMPT_MUST_NOT_LEAK'},usage:{totalTokens:tokens}}});
function sync(){execFileSync(process.execPath,[join(root,'scripts/sync-usage-bill.mjs'),dir,join(dir,'dsh')]);return JSON.parse(readFileSync(doc,'utf8'));}
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'chives-bill-'));inbox=join(dir,'billing','receipts');mkdirSync(inbox,{recursive:true});log=join(inbox,'test.jsonl');doc=join(dir,'billing','usage-summary.json');
 const sessionDir=join(dir,'dsh','sessions','chives-bots-cro--','session-X');mkdirSync(sessionDir,{recursive:true});journal=join(sessionDir,'session.v4.jsonl.zstd');});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
it('normalizes provider totals and reports missing usage independently of zero',()=>{
 expect(providerTokens({total_tokens:100,input_tokens:20,output_tokens:4})).toBe(100);
 expect(providerTokens({input_tokens:10,output_tokens:5,cache_creation_input_tokens:4,cache_read_input_tokens:3})).toBe(22);
 expect(providerTokens({prompt_tokens:0,completion_tokens:0})).toBe(0);
 expect(providerTokens({output_tokens:0})).toBe(null);
});
it('replays incremental receipts once, splits Beijing dates and isolates five bots, system calls and models',()=>{
 const live=sample('in-kernel',after,'known',40,{bot:'cro',ordinary:true,session:'session-X'});
 writeFileSync(journal,frame({type:'session',id:'session-X'},{type:'request/context',data:{model:'sample'}},{type:'assistant/attempt',seq:3,time:before},msg('history',before,100),msg('history',before,100)));
 put(sample('ended-across-midnight',before,'pending',null),sample('ended-across-midnight',after,'known',60,{started:before}),live,live,sample('miss',after,'unknown',null,{bot:'unassigned',model:'other'}));
 appendFileSync(journal,frame(msg('overlap',after+1,40)));
 const d=sync(),feb=d.periods.month['2026-02-01'].all,mar=d.periods.month['2026-03-01'],w=d.periods.week['2026-02-23'].all;
 expect(feb.tokens).toBe(100);expect(mar.all).toMatchObject({tokens:100,coins:.001,calls:3,unknown:1,pending:0});
 expect(w).toMatchObject({tokens:200,calls:5,unknown:2,bots:{ceo:{tokens:0},cio:{tokens:60},cro:{tokens:140},trader:{tokens:0},analyst:{tokens:0},unassigned:{unknown:1}}});
 expect(mar.models.other.all).toBeUndefined();expect(mar.models.other.unknown).toBe(1);
 expect(d.periods.day['2026-03-01'].all.buckets['00'].tokens).toBe(100);expect(d.issues).toBe(0);
 expect(readFileSync(doc,'utf8')).not.toMatch(/PRIVATE_PROMPT|session-X|ended-across-midnight/);expect(sync()).toEqual(d);
});
it('recovers a delayed receipt and an unfinished append, without counting retries of the importer',async()=>{
 const t=Date.now();put(sample('late',t-48*3600000,'pending',null));
 const text=JSON.stringify(sample('split',t,'known',30,{model:'constructor'}));appendFileSync(log,text.slice(0,10));sync();
 appendFileSync(log,text.slice(10)+'\n');put(sample('late',t,'known',70,{started:t-48*3600000}));
 const d=sync(),key=new Date(t+28800000).toISOString().slice(0,10);expect(d.periods.day[key].all).toMatchObject({tokens:100,calls:2,unknown:0,pending:0});
 const service=new BillingService(root,dir,join(dir,'dsh'));writeFileSync(doc,'{}');expect((await service.read() as typeof d).periods.day[key].all.tokens).toBe(100);
 await service.stop();
});
