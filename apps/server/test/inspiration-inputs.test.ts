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
