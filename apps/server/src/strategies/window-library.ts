import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,statSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {HistoricalBar,WindowPolicy,WindowBatch} from './fund-execution.js';
import {gunzipSync} from 'node:zlib';
import {historicalDistributions,exclusionReference,type CompanyActionAssessment} from './company-actions.js';
import type {FundStrategy} from './catalog.js';

const url='https://150.158.11.154/chives-data/windows/';
const stride=24,limit=8*1024*1024;
type Item={bytes:number;sha256:string};
type Index={schema:string;months:Record<string,Item>;through:string;distributions?:Item&{from?:string;through?:string};openingRisk?:Item};
const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest();
const pending=new Map<string,Promise<Buffer>>();
export function needsDepth(spec:Pick<FundStrategy,'title'|'rules'|'principle'|'summary'>){
  // Checking account quantities trade by trade does not require tick-by-tick market data.
  const text=[spec.title,spec.rules,spec.principle,spec.summary].join(' ').replaceAll('费用和可卖数量逐笔核对','费用和可卖数量核对');
  return /盘口|竞价|逐笔|打板|封单|委托队列|分时抢|高频|买一|卖一|五档/.test(text);
}
function decodeIndex(data:Buffer):Index{
  const obj=JSON.parse(data.toString('utf8')) as Index;
  if(obj.schema!=='opening-impact-v1'||!/^\d{4}-\d\d-\d\d$/.test(obj.through)||!obj.months)throw Error('历史撮合索引无效');
  for(const [month,item] of Object.entries(obj.months)){
    if(!/^\d{4}-\d\d$/.test(month)||!Number.isSafeInteger(item.bytes)||item.bytes<=0||item.bytes>limit||
        item.bytes%stride||!/^[0-9a-f]{64}$/.test(item.sha256))throw Error('历史撮合分片无效');
  }
  for(const a of [obj.distributions,obj.openingRisk]){
  if(a!==undefined&&(!a||!Number.isSafeInteger(a.bytes)||a.bytes<=0||a.bytes>limit||!/^[0-9a-f]{64}$/.test(a.sha256)))
    throw Error('历史辅助索引无效');
  }
  const cutoff=obj.distributions?.through;
  if(cutoff!==undefined&&(typeof cutoff!=='string'||!/^\d{4}-\d\d-\d\d$/.test(cutoff)||cutoff>obj.through))
    throw Error('分派索引截止日无效');
  const start=obj.distributions?.from;
  if(start!==undefined&&(!cutoff||typeof start!=='string'||!/^\d{4}-\d\d-\d\d$/.test(start)||start>cutoff||
      !Number.isFinite(Date.parse(start))||new Date(start).toISOString().slice(0,10)!==start))
    throw Error('分派索引起始日无效');
  return obj;
}
async function readRemote(file:string){
  const r=await fetch(url+file,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!r.ok||!r.body)throw Error('历史撮合库暂不可用 '+r.status);
  const chunks:Uint8Array[]=[];let size=0;
  for await(const chunk of r.body){
    size+=chunk.byteLength;if(size>(file==='index.json'?65536:limit))throw Error('历史撮合文件超限');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function save(path:string,body:Buffer){
  const tmp=path+'.'+randomUUID();
  try{writeFileSync(tmp,body,{flag:'wx',mode:0o600});renameSync(tmp,path);}
  finally{rmSync(tmp,{force:true});}
}
function once(key:string,read:()=>Promise<Buffer>){
  const existing=pending.get(key);if(existing)return existing;
  const task=read().finally(()=>pending.delete(key));pending.set(key,task);return task;
}
export function findImpact(data:Buffer,day:string,code:string,openCents:number){
  const id=sha([day,code,openCents].join('|')).subarray(0,16);
  let lo=0,hi=data.length/stride;
  while(lo<hi){
    const i=Math.floor((lo+hi)/2),offset=i*stride;
    const cmp=data.compare(id,0,16,offset,offset+16);
    if(cmp<0)lo=i+1;
    else if(cmp>0)hi=i;
    else{
      const ppm=data.readInt32LE(offset+16),lots=data.readUInt32LE(offset+20);
      if(!lots||Math.abs(ppm)>250000)return;
      return {ppm,lots};
    }
  }
}

/** Each run pins one manifest. Never send an order, strategy, code or budget to the server. */
export function windowLibrary(root:string,daily:string,cache:string,signal:AbortSignal,
 scenario:WindowPolicy['scenario']='standard',get=readRemote,through='',
 assess?:(day:string,at:Date,codes:readonly string[])=>CompanyActionAssessment){
  const config=JSON.parse(readFileSync(join(root,'config/history-execution.json'),'utf8'));
  const [original,capacityBps]=config[scenario];
  const calibration=config.calibration;
  mkdirSync(cache,{recursive:true,mode:0o700});
  const path=join(cache,'index.json');
  const stats={requests:0,cacheHits:0,matched:0,missing:0,months:[] as string[],
    missingByReason:{} as Record<string,number>,missingSamples:[] as {day:string;code:string;reason:string}[]};
  let index:Index|undefined,current='',data:Buffer|undefined,db:DatabaseSync|undefined;
  async function manifest(day:string){
    signal.throwIfAborted();
    if(!index){
      let refresh=true;
      try{
        index=decodeIndex(readFileSync(path));
        refresh=(get===readRemote&&!index.openingRisk)||Date.now()-statSync(path).mtimeMs>30*60*1000;
      }catch{}
      if(!index||refresh||index.through<(through||day)||(index.distributions?.through??index.through)<(through||day)){
        const old=index;
        try{
          const fresh=await once(path,async()=>{stats.requests++;return get('index.json');});
          index=decodeIndex(fresh);
          if(old&&old.through>index.through)throw Error('撮合数据日期倒退');
          if((old?.openingRisk&&!index.openingRisk)||(old?.distributions&&!index.distributions))throw Error('公共辅助索引缺失');
          if(old?.distributions?.through&&(!index.distributions?.through||index.distributions.through<old.distributions.through))
            throw Error('分派索引日期倒退');
          if(old?.distributions?.from&&(!index.distributions?.from||index.distributions.from>old.distributions.from))
            throw Error('分派历史覆盖缩短');
          save(path,fresh);
        }catch(e){index=old;if(!index)throw Error('未取得公共历史撮合数据，请检查服务器连接后重试。',{cause:e});}
      }
    }
    signal.throwIfAborted();
    return index;
  }
  let combined=assess;
  async function auxiliary(file:string,item:Item){
    const dest=join(cache,file);
    const valid=(b:Buffer)=>b.length===item.bytes&&sha(b).toString('hex')===item.sha256;
    let bytes:Buffer|undefined;
    try{const old=readFileSync(dest);if(valid(old))bytes=old;}catch{}
    const cached=!!bytes;
    if(!bytes)bytes=await once(dest+item.sha256,async()=>{
      stats.requests++;
      const body=await get(file);
      if(!valid(body))throw Error('公共辅助文件校验失败');
      return body;
    });
    signal.throwIfAborted();
    const payload=JSON.parse(gunzipSync(bytes,{maxOutputLength:48*1024*1024}).toString('utf8'));
    return {payload,commit(){if(!cached)save(dest,bytes);}};
  }
  let riskDays:Set<string>|undefined;
  let riskSnapshot:((day:string)=>{day:string;sha256:string;states:Record<string,string>}|undefined)|undefined;
  let risk:((day:string,code:string)=>string|undefined)|undefined;
  async function prepareRisk(snapshot:Index){
    if(!snapshot.openingRisk&&get===readRemote)throw Error('公共开盘风险状态未同步，暂停撮合');
    if(!snapshot.openingRisk||risk)return;
    const {payload,commit}=await auxiliary('opening-risk.json.gz',snapshot.openingRisk);
    const dates:string[]=payload.dates,states:Record<string,string>=payload.states;
    if(payload.schema!=='opening-risk-v1'||!Array.isArray(dates)||dates.at(-1)!==snapshot.through||
      dates.some((d,i)=>!/^\d{4}-\d\d-\d\d$/.test(d)||(i>0&&d<=dates[i-1]!))||
      !states||Object.entries(states).some(([c,v])=>!/^\d{6}\.(SH|SZ)$/.test(c)||typeof v!=='string'||v.length!==dates.length||/[^012]/.test(v)))
        throw Error('历史风险状态无效');
    riskDays=new Set(dates);
    const offsets=new Map(dates.map((d,i)=>[d,i]));
    const digest=snapshot.openingRisk.sha256;
    // A reviewed prior-day notice can resolve unknown risk, never an explicit normal flag.
    // Keep the original pack and all unrelated daily evidence byte-for-byte reproducible.
    const notices=readFileSync(join(root,'config/session-risk-notices.json'));
    const revisions=new Map<string,string>();
    for(const row of JSON.parse(notices.toString('utf8'))){
      const {day,code,source}=row;
      const published=/^https:\/\/static\.cninfo\.com\.cn\/finalpage\/(\d{4}-\d\d-\d\d)\/\d+\.PDF$/.exec(source)?.[1];
      if(!published||published>=day||!/^\d{4}-\d\d-\d\d$/.test(day)||!/^\d{6}\.SH$/.test(code)||
         !/^[a-f0-9]{64}$/.test(row.sha256)||row.was!=='0'||row.state!=='2'||!/^ST/.test(row.effective_name))
        throw Error('历史风险公告无效');
      const i=offsets.get(day),series=states[code];
      if(i===undefined||!series)continue;
      states[code]=series.slice(0,i)+(series[i]==='1'?'0':'2')+series.slice(i+1);
      revisions.set(day,sha(digest+'|'+day+'|'+sha(notices).toString('hex')).toString('hex'));
    }
    if(revisions.size)Object.assign(stats,{riskRevisions:Object.fromEntries(revisions)});
    const symbols=Object.keys(states);
    riskSnapshot=day=>{
      const offset=offsets.get(day);
      if(offset===undefined)return undefined;
      const daily:Record<string,string>={};
      for(const code of symbols)daily[code]=states[code]![offset]!;
      const reviewed=revisions.get(day);
      return reviewed?{day,sha256:reviewed,parentSha256:digest,states:daily}:{day,sha256:digest,states:daily};
    };
    risk=(day,code)=>states[code]?.[offsets.get(day)??-1];
    Object.assign(stats,{riskHash:snapshot.openingRisk.sha256,riskSessions:dates.length});
    commit();
  }
  async function prepareDistributions(last:string,first=last,days:readonly string[]=[]){
    const snapshot=await manifest(last),item=snapshot.distributions;
    if(item?.through&&item.through<last)throw Error('公共分派仅覆盖至 '+item.through+'，待更新至 '+last+' 后重试');
    if(item?.from&&item.from>first)throw Error('公共分派仅从 '+item.from+' 开始，无法覆盖 '+first);
    await prepareRisk(snapshot);
    if(riskDays){
      const gap=[first,...days,last].find(d=>!riskDays!.has(d));
      if(gap)throw Error('公共开盘风险状态缺少交易日 '+gap);
    }
    if(!item||!assess)return;
    const {payload,commit}=await auxiliary('distributions.json.gz',item);
    if(item.through&&payload.through!==item.through)throw Error('分派文件与索引截止日不一致');
    if(payload.through<last)throw Error('公共分派复核未覆盖模拟截止日');
    const verifiedPath=join(root,'config','reviewed-distributions.json');
    const checked=existsSync(verifiedPath)?readFileSync(verifiedPath):undefined;
    combined=historicalDistributions(payload,{assess},checked);
    if(checked)Object.assign(stats,{reviewedDistributionHash:sha(checked).toString('hex')});
    commit();
    Object.assign(stats,{distributionHash:item.sha256,distributionCount:payload.actions.length});
  }
  async function preflight(days:readonly string[],first=days[0]){
    const last=days.at(-1);
    if(!last)throw Error('没有可撮合交易日');
    const snapshot=await manifest(last);
    if(snapshot.through<last)throw Error('公共撮合库仅覆盖至 '+snapshot.through+'，待更新至 '+last+' 后重试');
    const missing=[...new Set(days.map(day=>day.slice(0,7)))].filter(key=>!snapshot.months[key]);
    if(missing.length)throw Error('公共撮合库缺少月份 '+missing.join('、'));
    await prepareDistributions(last,first,days);
  }
  async function month(key:string,day:string){
    const item=(await manifest(day)).months[key];if(!item)return;
    const file=key+'.bin',dest=join(cache,file);
    const valid=(b:Buffer)=>b.length===item.bytes&&sha(b).toString('hex')===item.sha256;
    try{const b=readFileSync(dest);if(valid(b)){stats.cacheHits++;return b;}}catch{}
    return once(dest+item.sha256,async()=>{
      stats.requests++;
      const b=await get(file);
      if(!valid(b))throw Error('撮合数据校验失败 '+key);
      save(dest,b);return b;
    });
  }
  // Finish downloading and checking every requested month before the first
  // billed decision. Keep only one monthly buffer in memory during matching.
  async function prepareTrial(days:readonly string[],first=days[0]){
    await preflight(days,first);
    const months=new Map(days.map(day=>[day.slice(0,7),day] as const));
    for(const [key,day] of months){
      signal.throwIfAborted();
      try{
        if(!await month(key,day))throw Error('缺少月份');
      }catch(cause){
        signal.throwIfAborted();
        throw Error('历史撮合月包未就绪 '+key+'，尚未开始模型分配，请检查网络或缓存后重试',{cause});
      }
      signal.throwIfAborted();
    }
  }
  async function coveredThrough(closed:string){
    const current=await manifest(closed);
    return [closed,current.through,current.distributions?.through??current.through].sort()[0]!;
  }
  return {stats,coveredThrough,preflight,prepareTrial,prepareDistributions,sessionRisk:(day:string)=>riskSnapshot?.(day),
    corporateActions:(day:string,at:Date,codes:readonly string[])=>combined?.(day,at,codes)??{actions:[],issues:[]},
    close(){db?.close();db=undefined;},async load(day:string,codes:readonly string[]):Promise<WindowBatch>{
    signal.throwIfAborted();
    const slipBps=calibration&&day>=calibration.effective?calibration.slipBps[scenario]:original;
    const policy={scenario,slipBps,capacityBps};
    const bars:HistoricalBar[]=[];
    if(!codes.length)return {bars,policy};
    const unique=[...new Set(codes)];
    // Diagnostics stay outside the signed inputs used for historical matching.
    function miss(code:string,reason:string){
      stats.missing++;
      stats.missingByReason[reason]=(stats.missingByReason[reason]??0)+1;
      if(stats.missingSamples.length<500)stats.missingSamples.push({day,code,reason});
    }
    const key=day.slice(0,7);
    if(key!==current){data=await month(key,day);current=key;stats.months.push(key);}
    signal.throwIfAborted();
    if(!data||!index||day>index.through){for(const code of unique)miss(code,'月包不可用或日期超出覆盖');return {bars,policy};}
    await prepareRisk(index);
    db??=new DatabaseSync(daily,{readOnly:true});
    const opening=db.prepare('SELECT open,adj_factor FROM bars WHERE date=? AND code=?');
    const previousBar=db.prepare('SELECT close,adj_factor FROM bars WHERE code=? AND date<? AND volume>0 ORDER BY date DESC LIMIT 1');
    const cutoff=new Date(day+'T09:30:00+08:00');
    const assessment=combined?.(day,cutoff,unique);
    for(const code of unique){
      const state=risk?.(day,code);
      if(risk&&state!=='1'&&state!=='2'){miss(code,'未核实开盘风险状态');continue;}
      const o=opening.get(day,code),prev=previousBar.get(code,day);
      if(!o){miss(code,'缺当日日线');continue;}
      if(!prev){miss(code,'缺前次有效收盘');continue;}
      const price=Number(o.open),previous=Number(prev.close);
      if(!(price>0&&previous>0&&Number(o.adj_factor)>0&&Number(prev.adj_factor)>0)){miss(code,'开盘价、前收或复权因子无效');continue;}
      if(assessment?.issues.some(i=>i.code===code&&(!i.exDate||i.exDate===day))){miss(code,'公司行动公告待核');continue;}
      const known=assessment?.actions.filter(a=>a.code===code&&a.exDate===day&&Date.parse(a.knownAt)<=+cutoff)??[];
      if(known.length>1||(!known.length&&o.adj_factor!==prev.adj_factor)){miss(code,'分派冲突或复权因子变动缺公告');continue;}
      const prior=exclusionReference(previous,known,code,day);
      // Adjustment ratios can corroborate a filing, never replace one.
      if(known.length&&Math.abs(previous*Number(prev.adj_factor)/Number(o.adj_factor)-prior)>.011){miss(code,'除权参考价与复权因子不符');continue;}
      const impact=findImpact(data,day,code,Math.round(price*100));
      if(!impact){miss(code,'月包未匹配日线开盘价');continue;}
      const rate=/^(30|68)/.test(code)?20:state==='2'&&day<'2026-07-06'?5:10;
      const bound=(n:number)=>Math.round(Math.round(prior*100)*(100+n)/100)/100;
      bars.push({code,price,...(state==='2'?{riskWarning:true as const}:{}),prev_close:prior,quote_time:day+'T09:35:00+08:00',limit_down:bound(-rate),limit_up:bound(rate),
        source:'opening-impact-v1/'+key+'/'+index!.months[key]!.sha256,volume_shares:impact.lots*100,
        impactPpm:impact.ppm});
    }
    stats.matched+=bars.length;
    return {bars,policy};
  }};
}
