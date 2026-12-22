import {expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store/index.js';
import {UserArchive} from '../src/settings/user-archive.js';
import {liveBriefs} from '../src/inspiration/inputs.js';
import {fileURLToPath} from 'node:url';
it('acquires public evidence for a company outside the portfolio, checks the primary disclosure and never sends memory in public queries',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-insp-sources-'));const store=Store.open(dir);
 const archive=new UserArchive(dir,fileURLToPath(new URL('../../../',import.meta.url)));const queries:string[]=[];
 try{
  archive.initialize();
  vi.stubGlobal('fetch',async(_url:string,r:{body:string})=>{
   queries.push(r.body);const {args}=JSON.parse(r.body);
   const data=args.url?{text:'验收款已经到账，尚未披露毛利。'}:{announcements:[{title:'合同进展',date:'2026-11-23',url:'https://example.invalid/a.pdf'}]};
   return new Response(JSON.stringify({status:'ok',data}));
  });
  const facts=liveBriefs({store,data:dir,gateway:'http://127.0.0.1',archive,mayRead:()=>true,portfolio:()=>false,
   ledger:async()=>{throw Error('不应访问持仓');},watchlist:()=>{throw Error('不应访问自选');},
   news:async()=>({domestic:{entries:[{title:'工业设备',source:'公开来源',day:'2026-11-23',url:'https://example.invalid/news'}]}}),
   boards:async()=>({boards:{test:{title:'公开榜单',asOf:'2026-11-23',rows:[{name:'模拟丙',code:'000000',metric:'2'}]}}})});
  const brief=await facts('cio',new Date('2026-11-23T03:00Z'));expect(brief.facts.some(f=>f.text.includes('验收款已经到账'))).toBe(true);
  expect(queries.map(s=>Object.keys(JSON.parse(s).args).sort())).toEqual([['code','end','limit','start'],['end_page','max_chars','start_page','url']]);
  expect(brief.context).toMatchObject({positions:null,watchlist:[]});
 }finally{vi.unstubAllGlobals();store.close();rmSync(dir,{recursive:true,force:true});}
});

it('gives hqr a published wave snapshot without treating screening as returns',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-insp-wave-'));const store=Store.open(dir);
 try{
  const brief=liveBriefs({store,data:dir,gateway:'',archive:new UserArchive(dir,fileURLToPath(new URL('../../../',import.meta.url))),
   mayRead:()=>false,portfolio:()=>false,ledger:async()=>null,watchlist:()=>[],news:async()=>null,boards:async()=>null,
   wave:()=>({date:'2026-12-04',version:'v1',generated:'2026-12-04T16:00:00+08:00',coverage:{valid:5014,expected:5016,status:'complete'},stocks:[],picks:[]})});
  const result=await brief('hqr',new Date('2026-12-05T02:00Z'));
  expect(result.facts[0]?.text).toContain('5014/5016');
  expect(result.facts[0]?.text).toContain('仅代表筛选结果');
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

it('checks overlapping MMO coverage without counting paused, expired or unauthorized rules',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chives-coverage-'));const store=Store.open(dir);
 try{
  const archive=new UserArchive(dir,fileURLToPath(new URL('../../../',import.meta.url)));archive.initialize();
  const now=new Date('2026-12-05T02:00Z'),stamp=now.toISOString();
  const insert=store.db.prepare("INSERT INTO watches(id,bot_id,code,label,plan,status,created_at,updated_at,expires_at) VALUES(?,'mmo',?,?,'{}','active',?,?,?)");
  for(const [i,code] of ['000001.SZ','000002.SZ','000003.SZ'].entries()){
   insert.run('rule'+i,code,'观察'+i,stamp,stamp,i===2?stamp:'2026-12-06T01:00Z');
  }
  store.settings.set('watch.pause:rule1',true);
  store.db.prepare("INSERT INTO technical_watches(code,title,manual,created_at) VALUES('000001.SZ','甲',1,?)").run(stamp);
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('行情离线')));
  let access=true;
  const brief=liveBriefs({store,data:dir,gateway:'',archive,mayRead:()=>true,portfolio:()=>access,
   ledger:async()=>({positions:[{code:'000001.SZ',name:'甲'}]}),
   watchlist:()=>['甲','乙','丙'].map((name,i)=>({name,code:'00000'+(i+1)+'.SZ'})),
   news:async()=>null,boards:async()=>null});
  const result=await brief('mmo',now);
  expect(result.facts[0]?.text).toContain('去重共3只，其中1只启用技术盯盘，1只设有未暂停且未到期的条件盯盘，两类均未配置2只');
  expect(result.context).toMatchObject({monitoringRules:[{label:'观察0'}]});
  access=false;
  const denied=await brief('mmo',now);
  expect(denied.context).not.toHaveProperty('monitoringRules');
  expect(denied.facts).toEqual([]);
 }finally{vi.unstubAllGlobals();store.close();rmSync(dir,{recursive:true,force:true});}
});
