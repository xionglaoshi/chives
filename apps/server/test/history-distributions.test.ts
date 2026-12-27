import {expect,it} from 'vitest';
import {historicalDistributions} from '../src/strategies/company-actions.js';

const code='601098.SH';
const a={id:code+'@2024-10-16',code,recordDate:'2024-10-15',exDate:'2024-10-16',paymentDate:'2024-10-17',
  knownAt:'2024-10-09T15:59:59.000Z',cashPerShare:0.1,source:'https://static.cninfo.com.cn/finalpage/2024-10-09/1221341868.PDF',
  revision:'a'.repeat(64),type:'cash-dividend' as const};
const review={code,filingDate:'2024-10-17',knownAt:'2024-10-17T15:59:59.000Z',title:'权益分派更正',
  source:'https://static.cninfo.com.cn/finalpage/2024-10-17/123.PDF'};
const pack={schema:'chives-distributions-v1',missing:[],through:'2024-10-31',actions:[a],reviews:[review]};
const local={assess:()=>({actions:[],issues:[]})};
it('hides future terms and applies a correction only after publication',()=>{
  const read=historicalDistributions(pack,local);
  const assess=(day:string,time='09:35:00')=>read(day,new Date(day+'T'+time+'+08:00'),[code]);
  expect(assess('2024-10-15')).toEqual({actions:[],issues:[]});
  expect(assess('2024-10-16')).toEqual({actions:[a],issues:[]});
  expect(assess('2024-10-17').actions).toEqual([a]);
  expect(assess('2024-10-17','23:59:59')).toMatchObject({actions:[],issues:[{code}]});
  expect(assess('2024-10-18').actions).toEqual([]);
});
it('retains local conflicts and rejects tampered disclosure clocks',()=>{
  const at=new Date('2024-10-16T03:00Z');
  const read=historicalDistributions(pack,{assess:()=>({actions:[{...a,cashPerShare:1}],issues:[]})});
  expect(read(a.exDate,at,[code])).toMatchObject({actions:[],issues:[{code}]});
  expect(()=>historicalDistributions({...pack,actions:[{...a,knownAt:'2024-09-09T15:59:59Z'}]},local)).toThrow();
  expect(()=>historicalDistributions({...pack,reviews:[{...review,verification:{checkedAt:review.knownAt,revision:a.revision}}]},local)).toThrow();
});
it('isolates a missing filing to the affected issuer and ex date, including prior-month notices',()=>{
  const gap={code:'002937.SZ',filingDate:'2024-09-28',exDate:'2024-10-16'};
  const assess=historicalDistributions({...pack,missing:[gap]},local);
  const at=new Date('2024-10-16T01:35Z');
  expect(assess('2024-10-15',new Date('2024-10-15T01:35Z'),[gap.code]).issues).toEqual([]);
  expect(assess(a.exDate,at,[gap.code,code])).toMatchObject({issues:[gap],actions:[a]});
  expect(assess(a.exDate,at,[code]).issues).toEqual([]);
});
it('excludes only the reviewed governance document and keeps actual corrections binding',()=>{
  const item={code:'002320.SZ',filingDate:'2025-09-03',knownAt:'2025-09-03T15:59:59.000Z',
    source:'https://static.cninfo.com.cn/finalpage/2025-09-03/1224635246.PDF',
    title:'《海南海峡航运股份有限公司利润分配管理规则》修订说明'};
  const assess=(reviews:unknown[])=>historicalDistributions({...pack,through:'2026-12-25',reviews},local)(
    '2026-12-21',new Date('2026-12-21T01:35Z'),[item.code]).issues;
  expect(assess([item])).toEqual([]);
  for(const change of [{source:item.source.replace('5246','5247')},{title:'权益分派实施更正公告'},{purpose:'rights-result'}])
    expect(assess([item,{...item,...change}])).toHaveLength(1);
});

import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CompanyActionStore,companyActionIndexDirectory,companyActionIndexKey} from '../src/strategies/company-actions.js';

it('uses the disclosed ex-price offset only once the exact paired supplement is visible',()=>{
  const code='002029.SZ', exDate='2025-06-20';
  const base={...a,code,id:code+'@'+exDate,recordDate:'2025-06-19',exDate,paymentDate:exDate,
    knownAt:'2025-06-13T15:59:59.000Z',source:'https://static.cninfo.com.cn/finalpage/2025-06-13/1223860679.PDF'};
  const notice={code,filingDate:exDate,knownAt:'2025-06-20T15:59:59.000Z',
    title:'七匹狼关于2024年年度权益分派实施的补充公告',source:'https://static.cninfo.com.cn/finalpage/2025-06-20/1223935029.PDF'};
  const data={...pack,through:'2026-11-09',actions:[base],reviews:[notice]};
  const read=historicalDistributions(data,local);
  const before=new Date(+new Date(notice.knownAt)-1),after=new Date(notice.knownAt);
  expect(read(exDate,before,[code])).toEqual({actions:[base],issues:[]});
  const revised=read(exDate,after,[code]);
  expect(revised).toMatchObject({issues:[],actions:[{cashForReference:0.0955966,cashPerShare:0.1,
    knownAt:notice.knownAt,source:notice.source}]});
  expect(revised.actions[0]?.revision).not.toBe(base.revision);
  expect(read(exDate,before,[code])).toEqual({actions:[base],issues:[]});
  for(const changed of [{actions:[]},{actions:[{...base,cashPerShare:1}]},{actions:[base,base]},
    {reviews:[{...notice,source:notice.source.replace('5029','5030')}]},
    {reviews:[notice,{...notice,title:'另一次更正'}]}]){
    expect(historicalDistributions({...data,...changed},local)(exDate,after,[code]).issues).toHaveLength(1);
  }
  const dir=mkdtempSync(join(tmpdir(),'paired-filing-'));
  try{
    const folder=companyActionIndexDirectory(dir,code);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,companyActionIndexKey(notice.source)+'.json'),JSON.stringify(notice));
    writeFileSync(join(dir,exDate+'.json'),JSON.stringify({version:1,actions:[base]}));
    const store=new CompanyActionStore(dir);
    expect(store.assess(exDate,before,[code])).toEqual({actions:[base],issues:[]});
    expect(store.assess(exDate,after,[code])).toEqual(revised);
    expect(historicalDistributions(data,store)(exDate,after,[code])).toEqual(revised);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('does not turn verified charter amendments into permanent dividend holds',()=>{
  for(const item of [
    {
        "code": "000895.SZ",
        "filingDate": "2024-03-27",
        "knownAt": "2024-03-27T15:59:59.000Z",
        "source": "https://static.cninfo.com.cn/finalpage/2024-03-27/1219409395.PDF",
        "title": "关于调整利润分配政策及修订《公司章程》的公告"
    },
    {
        "code": "600715.SH",
        "filingDate": "2024-06-18",
        "knownAt": "2024-06-18T15:59:59.000Z",
        "source": "https://static.cninfo.com.cn/finalpage/2024-06-18/1220377646.PDF",
        "title": "文投控股股份有限公司关于修订公司《章程》及利润分配政策相关条款的公告"
    },
    {
        "code": "688389.SH",
        "filingDate": "2025-04-11",
        "knownAt": "2025-04-11T15:59:59.000Z",
        "source": "https://static.cninfo.com.cn/finalpage/2025-04-11/1223058459.PDF",
        "title": "深圳普门科技股份有限公司关于变更公司注册资本、调整利润分配政策、修订《公司章程》并办理工商变更登记的公告"
    }
]){
    const assess=(review:typeof item)=>historicalDistributions({...pack,actions:[],through:'2026-12-25',reviews:[review]},local)(
      '2025-08-26',new Date('2025-08-26T01:35Z'),[item.code]);
    expect(assess(item)).toEqual({actions:[],issues:[]});
    expect(assess({...item,title:item.title+'（更正）'}).issues).toHaveLength(1);
    expect(assess({...item,source:item.source.replace('.PDF','0.PDF')}).issues).toHaveLength(1);
  }
});
