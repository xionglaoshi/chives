import { officialSource } from '../src/strategies/distribution-notice.js';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it } from 'vitest';
import { CompanyActionStore } from '../src/strategies/company-actions.js';
import { CompanyActionSync, normalizeDistribution } from '../src/strategies/company-action-sync.js';
import type { SignalDraft } from '../src/events/signals.js';

const filing={date:'2026-09-29',title:'半年度权益分派实施的公告',
  url:'http://www.cninfo.com.cn/new/disclosure/detail?stockCode=001309&announcementId=1225585295&announcementTime=2026-09-29'};
const seen=new Date('2026-09-30T12:00:00+08:00');
const document={url:filing.url,content_sha256:'a'.repeat(64),truncated:false,text:`
  证券代码：001309
  向全体股东每 10 股派 15 元人民币现金（含税；扣税后，每10股派 13.5 元）。
  同时，以资本公积金向全体股东每10股转增4.000000股。
  本次权益分派股权登记日为 2026 年 10 月 12 日，除权除息日为 2026 年 10 月 13 日。
  本次A股股东现金红利将于 2026 年10月13日通过托管证券公司直接划入其资金账户。
  转增的无限售条件流通股的起始交易日为 2026 年10月13日。
`};

it('accepts the stock-code heading and rejects a longer lookalike identifier',()=>{
  const text=document.text.replace('证券代码','股票代码');
  expect(normalizeDistribution('001309.SZ',filing,{...document,text},seen)).toHaveProperty('action');
  expect(normalizeDistribution('001309.SZ',filing,{...document,text:text.replace('001309','0013090')},seen)).toHaveProperty('pending');
});

it('uses the issuer tax-before amount, registration and listing dates and observed time',()=>{
  const record=normalizeDistribution('001309.SZ',filing,document,seen);
  expect(record).toEqual({action:{
    id:'001309.SZ@2026-10-13',code:'001309.SZ',type:'stock-distribution',recordDate:'2026-10-12',
    exDate:'2026-10-13',listingDate:'2026-10-13',paymentDate:'2026-10-13',cashPerShare:1.5,
    stockPerShare:.4,knownAt:seen.toISOString(),source:'https://static.cninfo.com.cn/finalpage/2026-09-29/1225585295.PDF',
    revision:document.content_sha256,
  }});
});

it('reads the standalone A-share table including split layout headers',()=>{
  const report={date:'2026-06-22',title:'2025年年度权益分派实施公告',
    url:'https://static.cninfo.com.cn/finalpage/2026-06-22/1225379934.PDF'};
  const text=`证券代码：600519
       除权（息）
  股份类别  股权登记日 最后交易日  现金红利发放日
       日
  Ａ股 2026/6/25 － 2026/6/26 2026/6/26
  差异化分红送转：否
  每股派发现金红利28.02423元（含税）
  `;
  expect(normalizeDistribution('600519.SH',report,{...document,url:report.url,text},seen)).toMatchObject({
    action:{type:'cash-dividend',recordDate:'2026-06-25',exDate:'2026-06-26',paymentDate:'2026-06-26',
            cashPerShare:28.02423},
  });
});

it('reads the listed date separately from the ex-date in the stock-only implementation table',()=>{
  const notice={date:'2022-07-16',title:'2021年年度权益分派实施公告',
    url:'https://static.cninfo.com.cn/finalpage/2022-07-16/1214056183.PDF'};
  const text=`证券代码：688189
    是否涉及差异化分红送转：否
    每股转增 0.4 股
    转增股本方案
                      新增无限售条件流通股份
    股权登记日  除权（息）日
                      上市日
    2022/7/21 2022/7/22 2022/7/25
    转增股本实施办法`;
  const observation=new Date('2022-07-16T23:59:59+08:00');
  const parse=(body:string)=>normalizeDistribution('688189.SH',notice,{...document,url:notice.url,text:body},observation);
  expect(parse(text)).toMatchObject({action:{type:'stock-distribution',recordDate:'2022-07-21',exDate:'2022-07-22',
    listingDate:'2022-07-25',stockPerShare:.4,cashPerShare:0}});
  expect(parse(text.replace('2022/7/25','2022/7/20'))).toHaveProperty('pending');
  expect(parse(text+'现金股利另见条款')).toHaveProperty('pending');
  expect(parse(text+'新增无限售条件流通股份上市日为2022年7月26日')).toHaveProperty('pending');
});

it('keeps missing or contradictory terms out of the ledger',()=>{
  expect(normalizeDistribution('002000.SZ',filing,document,seen)).toHaveProperty('pending');
  expect(normalizeDistribution('001309.SZ',filing,{...document,truncated:true},seen)).toHaveProperty('pending');
  const partial=document.text.replace('13 日。','14 日。');
  expect(normalizeDistribution('001309.SZ',filing,{...document,text:partial},seen)).toHaveProperty('pending');
  expect(normalizeDistribution('001309.SZ',{...filing,title:filing.title+'（更正）'},document,seen)).toHaveProperty('pending');
  expect(normalizeDistribution('001309.SZ',filing,{...document,text:document.text+'差异化分红送转：是'},seen)).toHaveProperty('pending');
});

it('separates a published diluted ex-price adjustment from the cash paid to qualifying holders',()=>{
  const report={date:'2026-12-09',title:'中期权益分派实施公告',
    url:'https://static.cninfo.com.cn/finalpage/2026-12-09/1225714598.PDF'};
  const text=`证券代码：002181
  向全体合格股东每10股派发现金股利人民币0.15元（含税）。
  本次权益分派股权登记日为：2026年12月15日，除权除息日为：2026年12月16日。
  中国结算代派的A股股东现金红利将于2026年12月16日划入资金账户。
  按公司现有总股本折算的每股现金红利，除息价格=股权登记日收盘价-0.0149822 元/股。`;
  const at=new Date('2026-12-09T22:00:00+08:00');
  expect(normalizeDistribution('002181.SZ',report,{...document,url:report.url,text},at)).toMatchObject({
    action:{type:'cash-dividend',cashPerShare:.015,cashForReference:.0149822},
  });
  expect(normalizeDistribution('002181.SZ',report,{...document,url:report.url,
    text:text.replace('-0.0149822 元/股','')},at)).toHaveProperty('pending');
});

it('reads both published ex-price adjustments and the actual share and cash entitlements',()=>{
  const notice={date:'2026-06-12',title:'2025年年度权益分派实施公告',
    url:'https://static.cninfo.com.cn/finalpage/2026-06-12/1225364737.PDF'};
  const body=`证券代码：688267
    是否涉及差异化分红送转：是
    每股现金红利0.20元（含税） 每股转增0.3股
                        新增无限售条件流
    股权登记日 除权（息）日              现金红利发放日
                          通股份上市日
    2026/6/17 2026/6/18 2026/6/19 2026/6/18
    登记在册的本公司全体股东。（公司回购专用证券账户除外）
    除权（息）参考价格=（前收盘价格-0.1965）÷（1+0.2948）元/股`;
  const parse=(text:string)=>normalizeDistribution('688267.SH',notice,{...document,url:notice.url,text},seen);
  expect(parse(body)).toMatchObject({action:{type:'stock-distribution',recordDate:'2026-06-17',exDate:'2026-06-18',
    listingDate:'2026-06-19',paymentDate:'2026-06-18',cashPerShare:.2,stockPerShare:.3,
    cashForReference:.1965,stockForReference:.2948}});
  expect(parse(body.replace('0.2948','0.31'))).toHaveProperty('pending');
  expect(parse(body.replace('公司回购专用证券账户除外','部分股东除外'))).toHaveProperty('pending');
  expect(parse(body+' 除权参考价格=（前收盘价格-0.1965）÷（1+0.2930）')).toHaveProperty('pending');
  expect(parse(body+' 新增无限售条件流通股份上市日为2026年6月22日')).toHaveProperty('pending');
});

it('reads a split listing-date header and an explicit zero cash adjustment',()=>{
  const notice={date:'2026-06-11',title:'2025年年度权益分派实施公告',
    url:'https://static.cninfo.com.cn/finalpage/2026-06-11/1225362445.PDF'};
  const text=`证券代码：688270
    是否涉及差异化分红送转：是
    每股转增0.4股
    新增无限售条件流通股
    股权登记日 除权（息）日
    份上市日
    2026/6/16 2026/6/17 2026/6/17
    2. 分派对象：登记在册的本公司全体股东。
    公司通过回购专用证券账户所持有的本公司股份，不参与本次权益分派。
    3. 差异化分红送转方案
    不派发现金红利。除权（息）参考价格=（前收盘价格-0）÷（1+0.3993）元/股`;
  expect(normalizeDistribution('688270.SH',notice,{...document,url:notice.url,text},seen)).toMatchObject({
    action:{type:'stock-distribution',recordDate:'2026-06-16',exDate:'2026-06-17',
      listingDate:'2026-06-17',paymentDate:'2026-06-17',cashPerShare:0,stockPerShare:.4,
      cashForReference:0,stockForReference:.3993},
  });
});

it('requires a successful issuer result before using A-share rights terms',()=>{
  const notice={date:'2022-04-29',title:'东方证券股份有限公司A股配股发行结果公告',
    url:'https://static.cninfo.com.cn/finalpage/2022-04-29/1213214263.PDF'};
  const text=`证券代码：600958
    A 股配股发行结果公告
    截至2022年4月20日（股权登记日），按每10股配售2.8股。
    股东以每股人民币8.46元的价格参与配售。故本次东方证券A股配股发行成功。
    本公告刊登当日（2022年4月29日，T+7日）为本次A股配股除权基准日。
    东方证券A股股票自2022年4月29日起复牌。`;
  const parse=(body:string)=>normalizeDistribution('600958.SH',notice,{...document,url:notice.url,text:body},seen);
  expect(parse(text)).toMatchObject({action:{type:'rights-reference',recordDate:'2022-04-20',exDate:'2022-04-29',
    subscriptionPrice:8.46,offeredRatio:.28}});
  expect(parse(text.replace('发行成功','发行失败'))).toMatchObject({hold:{rights:true,exDate:'2022-04-29'}});
  expect(parse(text+'每10股配售2.9股')).toMatchObject({hold:{rights:true}});
  expect(parse(text.replace('29日起复牌','28日起复牌'))).toMatchObject({hold:{rights:true}});
  const preliminary={...notice,title:'东方证券股份有限公司A股配股发行公告'};
  expect(normalizeDistribution('600958.SH',preliminary,{...document,url:notice.url,text},seen)).not.toHaveProperty('action');
});

it('counts only securities with fresh verified terms across all batches',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-company-action-coverage-'));
  const codes=['600001.SH','600002.SH','600003.SH','600004.SH','600005.SH'];
  const source='https://static.cninfo.com.cn/finalpage/2026-09-29/1225585295.PDF';
  let unavailableTerms=true,clock=seen;
  const server=createServer((request,response)=>{
    let input='';
    request.setEncoding('utf8');
    request.on('data',chunk=>{input+=chunk;});
    request.on('end',()=>{
      const {args}=JSON.parse(input) as {args:{code?:string;url?:string}};
      const data=args.url?{...document,url:source,text:unavailableTerms?'证券代码：600004':
        document.text.replace('001309','600004')}:
        {code:args.code,next_offset:null,announcements:args.code===codes[3]?[{...filing,url:source}]:[]};
      response.setHeader('Content-Type','application/json');
      response.end(JSON.stringify({status:'ok',as_of:clock.toISOString(),data}));
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();
  if(!address||typeof address==='string')throw Error('missing test gateway socket');
  const sync=new CompanyActionSync(directory,'http://127.0.0.1:'+address.port,()=>clock);
  try{
    expect(sync.coverage(codes)).toEqual({expected:5,verified:0});
    expect(await sync.tick(codes)).toMatchObject({checked:4,pending:1});
    expect(sync.coverage(codes)).toEqual({expected:5,verified:3});
    expect(await sync.tick(codes)).toMatchObject({checked:1,pending:0});
    expect(sync.coverage([...codes,codes[4]!])).toEqual({expected:5,verified:4});
    expect(await sync.tick(codes)).toMatchObject({checked:0});
    clock=new Date(+seen+2*60*60_000+1);
    expect(sync.coverage(codes)).toEqual({expected:5,verified:0});
    unavailableTerms=false;
    expect(await sync.tick(codes)).toMatchObject({checked:4,pending:0,actions:1});
    expect(await sync.tick(codes)).toMatchObject({checked:1,pending:0});
    expect(sync.coverage(codes)).toEqual({expected:5,verified:5});
  }finally{
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    rmSync(directory,{recursive:true,force:true});
  }
});

it('reads all pages and leaves one verifiable entry after a later sync',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-issuer-actions-'));
  const offsets:number[]=[];
  const server=createServer((request,response)=>{
    let input='';
    request.setEncoding('utf8');
    request.on('data',chunk=>{input+=chunk;});
    request.on('end',()=>{
      const {args}=JSON.parse(input) as {args:{url?:string;offset?:number}};
      if(args.offset!=null)offsets.push(args.offset);
      const data=args.url?document:{code:'001309.SZ',next_offset:args.offset===0?100:null,
        announcements:args.offset===0?[]:[filing]};
      response.setHeader('Content-Type','application/json');
      response.end(JSON.stringify({status:'ok',as_of:seen.toISOString(),data}));
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const addr=server.address();
  if(!addr||typeof addr==='string')throw Error('missing test gateway socket');
  try{
    const gateway='http://127.0.0.1:'+addr.port;
    await new CompanyActionSync(directory,gateway,()=>seen).tick(['001309.SZ']);
    await new CompanyActionSync(directory,gateway,()=>new Date('2026-10-01T12:00:00+08:00')).tick(['001309.SZ']);
    expect(offsets).toEqual([0,100,0,100]);
    expect(readdirSync(directory).filter(file=>file.endsWith('.json'))).toEqual(['2026-09-30.json']);
    const store=new CompanyActionStore(directory);
    expect(store.forDate('2026-10-13',new Date(+seen-1),['001309.SZ'])).toEqual([]);
    expect(store.forDate('2026-10-13',seen,['001309.SZ'])).toHaveLength(1);
  }finally{
    server.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

it('freezes an earlier plan when a later issuer correction cannot be reconciled',()=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-issuer-action-review-'));
  const action=normalizeDistribution('001309.SZ',filing,document,new Date('2026-10-11T12:00:00+08:00'));
  if(!('action' in action))throw Error('expected the original distribution');
  const changedAt=new Date('2026-10-10T10:00:00+08:00');
  const changed={date:'2026-10-10',title:'权益分派实施公告更正',
    url:'https://static.cninfo.com.cn/finalpage/2026-10-10/1225585399.PDF'};
  const review=normalizeDistribution('001309.SZ',changed,{...document,url:changed.url,content_sha256:'b'.repeat(64)},changedAt);
  if(!('hold' in review))throw Error('expected a review requirement');
  try{
    writeFileSync(join(directory,'2026-10-11.json'),JSON.stringify({version:1,actions:[action.action],reviewHolds:[review.hold]}));
    const store=new CompanyActionStore(directory);
    expect(store.forDate('2026-10-13',new Date('2026-10-13T08:00:00+08:00'),['001309.SZ'])).toEqual([]);
  }finally{rmSync(directory,{recursive:true,force:true});}
});

it('holds only the indexed security through a PDF outage, then requires verified applicable terms',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'chives-issuer-correction-index-'));
  const code='001309.SZ',otherCode='001310.SZ',tradeDay='2026-10-13';
  const original=normalizeDistribution(code,filing,document,seen);
  if(!('action' in original))throw Error('expected a verified base action');
  const other={...original.action,code:otherCode,id:otherCode+'@'+tradeDay};
  writeFileSync(join(directory,'2026-09-30.json'),JSON.stringify({version:1,actions:[original.action,other]}));
  const correction={date:'2026-10-10',title:'半年度权益分派补充公告',
    url:'https://www.cninfo.com.cn/new/disclosure/detail?stockCode=001309&announcementId=1225585399&announcementTime=2026-10-10'};
  const canonical='https://static.cninfo.com.cn/finalpage/2026-10-10/1225585399.PDF';
  const confirmation={date:'2026-10-12',title:'半年度权益分派实施公告',
    url:'https://static.cninfo.com.cn/finalpage/2026-10-12/1225585499.PDF'};
  const correctionRevision='b'.repeat(64),confirmationRevision='c'.repeat(64);
  const seenAt=new Date('2026-10-10T10:00:00+08:00');
  let clock=seenAt,phase:'outage'|'truncated'|'recovered'|'confirmed'='outage';
  const requests:string[]=[],signals:SignalDraft[]=[];
  let firstRequest!:()=>void,allowFailure!:()=>void;
  const requested=new Promise<void>(resolve=>{firstRequest=resolve;});
  const release=new Promise<void>(resolve=>{allowFailure=resolve;});
  const server=createServer((request,response)=>{
    let input='';
    request.setEncoding('utf8');
    request.on('data',chunk=>{input+=chunk;});
    request.on('end',async()=>{
      const {args}=JSON.parse(input) as {args:{url?:string}};
      response.setHeader('Content-Type','application/json');
      if(args.url)requests.push(args.url);
      if(args.url&&phase==='outage'){
        firstRequest();
        await release;
        response.statusCode=503;
        response.end('{}');
        return;
      }
      const data=args.url===confirmation.url?{...document,url:args.url,content_sha256:confirmationRevision}
        :args.url?{...document,url:args.url,content_sha256:correctionRevision,truncated:phase==='truncated',
          text:document.text.replace(/10 月 13 日/g,'11 月 13 日')}
        :{code,next_offset:null,announcements:phase==='confirmed'?[confirmation]:phase==='recovered'?[]:[correction]};
      response.end(JSON.stringify({status:'ok',as_of:clock.toISOString(),data}));
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();
  if(!address||typeof address==='string')throw Error('missing test gateway socket');
  const sync=()=>new CompanyActionSync(directory,'http://127.0.0.1:'+address.port,()=>clock,
    batch=>signals.push(...batch)).tick([code]);
  try{
    const outcome=sync().then(()=>null,(error:unknown)=>error);
    await requested;
    const read=(at:Date)=>new CompanyActionStore(directory).assess(tradeDay,at,[code,otherCode]);
    expect(read(new Date(+seenAt-1))).toEqual({actions:[original.action,other],issues:[]});
    const indexIssue={code,source:canonical,filingDate:correction.date,knownAt:seenAt.toISOString(),
      reason:'已发现权益分派更正索引，原文待核',revisions:[]};
    expect(read(clock)).toEqual({actions:[other],issues:[indexIssue]});
    allowFailure();
    expect(await outcome).toBeInstanceOf(Error);
    expect(read(clock)).toEqual({actions:[other],issues:[indexIssue]});

    phase='truncated';
    clock=new Date('2026-10-10T11:00:00+08:00');
    await expect(sync()).rejects.toThrow('实施公告原文待补');
    expect(read(clock)).toEqual({actions:[other],issues:[indexIssue]});

    phase='recovered';
    clock=new Date('2026-10-10T12:00:00+08:00');
    await expect(sync()).resolves.toMatchObject({checked:1,pending:1});
    expect(requests.at(-1)).toBe(canonical);
    expect(read(clock)).toEqual({actions:[other],issues:[{code,filingDate:correction.date,knownAt:clock.toISOString(),
      reason:'更正、补充或撤销公告待复核',revisions:[correctionRevision]}]});
    expect(read(new Date(+clock-1))).toEqual({actions:[other],issues:[indexIssue]});
    const indexSignals=signals.filter(signal=>signal.payload.status==='原文待核');
    expect(indexSignals).toHaveLength(3);
    expect(indexSignals.every(signal=>JSON.stringify(signal)===JSON.stringify(indexSignals[0]))).toBe(true);

    phase='confirmed';
    clock=new Date('2026-10-12T12:00:00+08:00');
    await expect(sync()).resolves.toMatchObject({actions:1,pending:0});
    expect(read(clock)).toEqual({actions:[expect.objectContaining({code,revision:confirmationRevision}),other],issues:[]});
    expect(read(seenAt)).toEqual({actions:[other],issues:[indexIssue]});
  }finally{
    allowFailure();
    server.close();
    rmSync(directory,{recursive:true,force:true});
  }
});

it('keeps the actual dividend separate from the diluted previous-close deduction',()=>{
  const notice={date:'2024-10-09',title:'半年度权益分派实施公告',
    url:'https://static.cninfo.com.cn/finalpage/2024-10-09/1221342427.PDF'};
  const body=`证券代码：603529 差异化分红送转：是 每股现金红利为0.332元（含税）
    股份类别 股权登记日 最后交易日 除权（息）日 现金红利发放日
    Ａ股 2024/10/15 － 2024/10/16 2024/10/16
    除权除息参考价格=（前收盘价格-0.3317元/股）/（1+0）`;
  const parse=(text:string)=>normalizeDistribution('603529.SH',notice,{...document,url:notice.url,text},seen);
  expect(parse(body)).toMatchObject({action:{cashPerShare:.332,cashForReference:.3317}});
  expect(parse(body+' 股权登记日收盘价-0.332元/股')).toHaveProperty('pending');
});

it('checks the record date and the zero share change in differential cash formulas',()=>{
  const body=document.text.replace(/同时.*|转增的无限售.*/g,'')+'差异化分红送转：是';
  const parse=(formula:string)=>normalizeDistribution('001309.SZ',filing,{...document,text:body+formula},seen);
  const dated='股权登记日收盘价-按公司总股本折算的每股现金红利=公司2026年10月12日收盘价-1.40元/股';
  const sh='除权(息)参考价格=(前收盘价格-1.41)÷(1+0)元/股三、相关日期';
  expect(parse(dated)).toMatchObject({action:{cashPerShare:1.5,cashForReference:1.4}});
  expect(parse(dated.replace('12日','13日'))).toHaveProperty('pending');
  expect(parse(sh)).toMatchObject({action:{cashForReference:1.41}});
  expect(parse(sh.replace('1+0','1+0.1'))).toHaveProperty('pending');
  expect(parse(dated+sh)).toHaveProperty('pending');
});

it('separates a repeated adjusted gross amount from the buyback reference and rejects ambiguity',()=>{
  const parse=(text:string)=>normalizeDistribution('001309.SZ',filing,{...document,text},seen);
  const text=`证券代码：001309 原方案每10股派发现金红利0.27元（含税）。
  调整方案每10股派现金红利0.271427元（含税）。
  扣除回购股份10,000股后的1,000,000股为基数，每10股派0.271427元人民币现金（含税）。
  除权除息价计算时，每股现金红利应以0.0265847元/股计算（每股现金红利=现金分红总额÷总股本）。
  股权登记日为2026年10月12日，除权除息日为2026年10月13日。现金红利将于2026年10月13日发放。`;
  expect(parse(text)).toMatchObject({action:{cashPerShare:0.271427/10,cashForReference:0.0265847}});
  for(const changed of [text.replace('回购','其他'),text.replace('0.271427','0.27'),
    text.replace('0.0265847','0.03'),text.replace('总额÷总股本','总额÷其他'),text+'每10股派1元（含税）']){
    expect(parse(changed)).toHaveProperty('pending');
  }
});

it('accepts 除权日（除息日） and blocks contradictory dates',()=>{
  const text=document.text.replace('除权除息日为','除权日（除息日）为：');
  const parse=(text:string)=>normalizeDistribution('001309.SZ',filing,{...document,text},seen);
  expect(parse(text)).toEqual(parse(document.text));
  expect(parse(text+'除权除息日为2026年10月14日。')).toMatchObject({pending:expect.any(String)});
});

it('uses a standalone 除息日 only for cash and checks the A-share listing column separately',()=>{
  const parse=(text:string)=>normalizeDistribution('001309.SZ',filing,{...document,text},seen);
  const body=document.text.replace('除权除息日为','除息日为：');
  expect(parse(body)).toHaveProperty('pending');
  expect(parse(body.replace(/同时.*。/,'').replace(/转增的.*。/,''))).toMatchObject({action:{type:'cash-dividend',exDate:'2026-10-13'}});
  const table=document.text.split('本次权益分派股权')[0]+
    '股份类别 股权登记日 最后交易日 除权（息）日 新增无限售条件流通股份上市日 现金红利发放日 Ａ股 2026/10/12－2026/10/13 2026/10/14 2026/10/13';
  expect(parse(table)).toMatchObject({action:{listingDate:'2026-10-14',paymentDate:'2026-10-13'}});
  const wrapped=table.replace(
    '股份类别 股权登记日 最后交易日 除权（息）日 新增无限售条件流通股份上市日 现金红利发放日',
    '新增无限售\n股份类别 股权登记日 最后交易日 除权（息）日 条件流通股 现金红利发放日\n份上市日');
  expect(parse(wrapped)).toEqual(parse(table));
  for (const [before,after] of [['现金红利发','放日'],['现金红利','发放日']]) {
    const header=wrapped.replace('新增无限售','新增无限售'+before).replace('条件流通股 现金红利发放日','条件流通股 '+after);
    expect(parse(header)).toEqual(parse(table));
  }
  expect(parse(table+'除息日为2026年10月15日')).toHaveProperty('pending');
});

it('preserves exact CNINFO PDF path case and rejects changed suffix or date',()=>{
  const url='https://static.cninfo.com.cn/finalpage/2025-01-03/1222225064.pdf';
  const source=(path:string)=>officialSource('301586.SZ',{...filing,date:'2025-01-03',url:path});
  expect(source(url)).toBe(url);
  for(const bad of [url+'.html',url+'?x',url.replace('01-03','01-02'),url.replace('static.','fake.')]){
    expect(source(bad)).toBeUndefined();
  }
});
