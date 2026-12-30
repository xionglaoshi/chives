import {publicSelection,type marketLists,type Observation,type ScreenSource} from './strategies/market-selection.js';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readdirSync,renameSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {gzip,gzipSync,gunzipSync} from 'node:zlib';
import {promisify} from 'node:util';
import {createHash,randomBytes} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {MarketListing,type Page} from './market-listing.js';
import {DatabaseSync} from 'node:sqlite';
import {userInfo,hostname,platform} from 'node:os';
import {fundPackageDigest, fundPackageSchema} from './bots/fund-package.js';
import type {readInstalledFund} from './bots/fund-install.js';
import type {WaveFund} from './strategies/fund.js';

const packEvent=promisify(gzip);
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
type Installed=ReturnType<typeof readInstalledFund>;
type Identity={uid:string;device:string;recovery:string;endpoint?:string};
type Parent={uid:string;bot:string;version:string};
type QueueItem={bot:string;seq:number;payload:string|Uint8Array};
const localLimit=64*1024*1024;
function storedEvent(payload:string){
  const size=Buffer.byteLength(payload);
  if(size<256*1024||size>localLimit)return payload;
  const compressed=gzipSync(payload,{level:1});
  return compressed.length<size?compressed:payload;
}
type Workbench={overview:ReturnType<WaveFund['workbenchOverview']>;lists:ReturnType<typeof marketLists>};
type HostSource={studyIndex?:(study:NonNullable<ReturnType<Installed['revisions']['active']>['research']>)=>number[];prepare?:()=>Promise<Observation>|undefined;workbench?:(morning?:Observation)=>Workbench;readScreen?:ScreenSource;experiments?:import('./api/protocol.js').StudyReview[];display?:{name:string;introduction:string};portrait?:string;provider?:string;fund:Installed;account:WaveFund;model:string;modelTokens?:number|null;modelUsage?:{model:string;calls:number;measured:number;tokens:number|null}[]};
export const defaultHub='https://150.158.11.154/chivesmcp';
// A test deployment always uses a separate path, storage and access boundary.
function validationHeaders(endpoint:string):Record<string,string>{
  const token=process.env.CHIVESMCP_VALIDATION_TOKEN;
  if(endpoint.endsWith('/chivesmcp-validation')&&token&&process.env.CHIVESMCP_HOME)
    return {'X-Chives-Validation':token};
  return {};
}
const privateField=/^(?:(?:x[_-]?)?api[_-]?key|password|(?:access[_-]?|refresh[_-]?)?token|(?:client[_-]?)?secret|private[_-]?key|authorization|credentials?|env|command|__proto__|prototype)$/i;
const privateContent=/"(?:api_?key|password|token|secret|authorization|credentials?|env|command|__proto__|prototype)"\s*:|bearer\s+[\w.-]{12,}|sk-[\w-]{20,}|(?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|password|client[_-]?secret)\s*["']?\s*[:=]\s*\S+|[\\/](?:Users|home)[\\/][^\\/\r\n]+[\\/]|(?:^|[^a-zA-Z0-9])(?:[A-Za-z]:[\\/]|~[\\/]|%USERPROFILE%[\\/]|file:\/\/)|\\\\[^\\\s]+\\|-----BEGIN .*PRIVATE KEY/i;
export function checkPublicRules(pkg:unknown){
  const raw=JSON.stringify(pkg,(field,value:unknown)=>{
    if(privateField.test(field)||privateContent.test(field)||(typeof value==='string'&&privateContent.test(value)))
      throw Error('策略中含凭证、私人路径或命令字段，请移除后再创建。');
    return value;
  });
  if(Buffer.byteLength(raw)>950_000)throw Error('公开策略包过大，请精简附件。');
}
// Inspect the original queued event before delta encoding or gzip. Strategy
// limits do not apply to ledgers, which may contain 100,000 executions.
const publicRows={
  positions:new Set(['code','name','shares','cost','close']),
  research:new Set(['code','name','category','date','price']),
  plans:new Set(['code','name','category','date','price','hits','total','signal','budget']),
  trades:new Set(['code','name','side','shares','price','cost','date','at']),
  curve:new Set(['date','equity','benchmark','weight','count']),
  hits:new Set(['date','code','name','at']),
  outcomes:new Set(['fill','status','realizedPnl','code','name','side','date','at']),
  revisions:new Set(['at','day','digest','base','release','source']),
  modelUsage:new Set(['model','calls','measured','tokens']),
};
const markFields=new Set(['day','phase','generated','weight','count','benchmark']);
const parentFields=new Set(['uid','bot','version']);
const stateFields=new Set(['replayThrough','installedAt','name','introduction','portrait','version','model','provider','status','initial','cash','equity','modelTokens','researchPhase','researchReady','touch']);
const eventFields=new Set(['uid','bot','seq','stamp']);
function checkScalar(fields:Set<string>,key:string,value:unknown){
  if(!fields.has(key)||value!==null&&typeof value==='object'||typeof value==='string'&&privateContent.test(value))
    throw Error('公开账本含非公开字段或敏感内容。');
}
function checkRow(fields:Set<string>,row:unknown){
  if(!row||typeof row!=='object'||Array.isArray(row))throw Error('公开账本格式异常。');
  for(const key of Object.keys(row))checkScalar(fields,key,(row as Record<string,unknown>)[key]);
}
function checkLedger(state:Record<string,unknown>){
  if(!state||typeof state!=='object'||Array.isArray(state))throw Error('公开账本格式异常。');
  for(const [key,value] of Object.entries(state)){
    if(Object.hasOwn(publicRows,key)){
      if(!Array.isArray(value))throw Error('公开账本格式异常。');
      const fields=publicRows[key as keyof typeof publicRows];
      for(const item of value)checkRow(fields,item);
    }else if(key==='studyIndex'){
      if(!Array.isArray(value)||value.some(v=>!Number.isFinite(v)||v<0))throw Error('研究基准数据异常');
    }else if(key==='gap')checkRow(new Set(['from','to','count','resume']),value);
    else if(key==='metrics')checkRow(new Set(['daily','ytd','annual','nav','drawdown','marketValue']),value);
    else if(key==='journal'){
      if(!value||typeof value!=='object'||privateContent.test(JSON.stringify(value))||Buffer.byteLength(JSON.stringify(value))>500000)throw Error('复盘数据异常');
      for(const [part,rows] of Object.entries(value)){
        const keys=({experiments:'date start end stage result base candidate baseLoss candidateLoss sales',selection:'code name round price change volumeRatio category reason',orders:'code name side budget signal reason',reviews:'date lines',assessment:'phase signalDate outcome batches candidateCount',transitions:'from to effectiveDay at'} as Record<string,string>)[part];
        if(!keys||!Array.isArray(rows))throw Error('复盘数据异常');
        for(const row of rows)checkRow(new Set(keys.split(' ')),row);
      }
    }else if(key==='valuation')checkRow(markFields,value);
    else if(key==='parent'){
      if(value!==null)checkRow(parentFields,value);
    }else checkScalar(stateFields,key,value);
  }
}

// Link each recorded attempt to the immutable fill ledger. A rejection never adds a fill.
function executionOutcomes(rows:ReturnType<WaveFund['report']>['trades']){
  let fill=0;
  return rows.slice().reverse().map(({code,name,side,date,at,shares,price,status,realizedPnl})=>
    shares>0&&price!==null?{fill:fill++,status,realizedPnl:realizedPnl??null}:{code,name,side,date,at,status});
}
type PublicRevision={digest:string;base:string;release:string;source:string};
const revisionCache=new WeakMap<Installed['revisions'],Map<string,PublicRevision>>();
function publicRevisions(revisions:Installed['revisions']){
  const cache=revisionCache.get(revisions)??new Map<string,PublicRevision>();
  revisionCache.set(revisions,cache);
  return revisions.history().map(({id,at,effectiveDay})=>{
    if(!cache.has(id)){
      const draft=revisions.get(id);
      cache.set(id,{digest:draft.digest,base:draft.base,release:draft.package.release,source:draft.source?.kind??'manual'});
    }
    return {...cache.get(id)!,at,...(effectiveDay?{day:effectiveDay}:{})};
  });
}
function publishable(src:HostSource,parent:Parent|null,r:ReturnType<WaveFund["report"]>,desk?:Workbench){
  const {fund,account,model}=src;
  const pkg=fund.revisions.active();
  checkPublicRules(pkg);
  const day=r.last;
  const current=desk?undefined:account.currentResearch;
  const {overview,lists}=desk??{};
  // Older host adapters only supplied settled screens. Never union those with a workbench list.
  const screened=desk?undefined:publicSelection(r.liveAsOf?account.workbenchSelection():r,src.readScreen);
  const research=lists?.research??[...new Map([...(screened?.research??current?.stocks??day?.evidence??[]),
    ...current?.stocks??[]].map(({code,name})=>[code,{code,name:name||code}])).values()];
  const selection=lists?.plans.filter(x=>x.category!=='待执行').map(({code,name,category})=>({code,name,category}))??screened?.plans;
  const point=(row:Workbench['overview']['series'][number])=>({benchmark:row[2],weight:row[3],count:row[4]});
  const series=overview?.series;
  const live=r.liveAsOf&&series?.at(-1)?.[0]===day?.date?series?.at(-1):undefined;
  const held=overview?.last;
  // Cash plus shares can differ from equity when a dividend is still receivable.
  const marketValue=held?held.positions.some(p=>!(p.close>0)||held.gaps.some(x=>x.includes(p.code.slice(0,6))))?
    null:Math.round(held.positions.reduce((sum,p)=>sum+p.shares*p.close,0)*100)/100:
    day?.equity!=null?Math.max(0,Math.round((day.equity-day.cash)*100)/100):null;
  const prev=r.curve.filter(x=>day&&x.date<day.date);
  const rate=(base?:{equity:number|null})=>day?.equity!=null&&(!base||base.equity)?(Math.abs(day.equity-(base?.equity??r.initial))<.005?0:day.equity/(base?.equity??r.initial)-1):null;
  const state={
    ...(r.replayThrough?{replayThrough:r.replayThrough}:{}),provider:src.provider??model,
    metrics:{daily:overview?overview.daily:rate(prev.at(-1)),ytd:overview?overview.ytd:rate(prev.filter(x=>x.date.slice(0,4)!==day?.date.slice(0,4)).at(-1)),
      annual:r.fundAnnualizedReturn,nav:r.fundNetAssetValue,drawdown:r.drawdown,marketValue},
    journal:{...(src.experiments?.length?{experiments:src.experiments}:{}),selection:selection??(day?.evidence??[]).slice(0,500).map(({code,name,round,price,change,volumeRatio,category,reason})=>({code,name,round,price,change,volumeRatio,category,reason})),orders:(day?.pending??[]).map(({code,name,side,budget,signal,reason})=>({code,name,side,budget,signal,reason})),
      reviews:(r.reviews??[]).map(({date,lines})=>({date,lines:JSON.stringify(lines)})),
      assessment:r.lastDecision?[{phase:r.lastDecision.phase,signalDate:r.lastDecision.signalDate,outcome:r.lastDecision.outcome,batches:r.lastDecision.batches,candidateCount:r.lastDecision.candidateCount}]:[],
      transitions:(r.ruleTransitions??[]).map(({from,to,effectiveDay,at})=>({from,to,effectiveDay,at}))},
    ...(src.display?{introduction:src.display.introduction}:{}),...(src.portrait?{portrait:src.portrait}:{}),
    ...(fund.identity.installedAt?{installedAt:fund.identity.installedAt}:{}),
    name:src.display?.name??fund.identity.name,version:fundPackageDigest(pkg),model,status:account.trashed?'stopped':r.status,initial:r.initial,
    ...(day?.date&&Number.isFinite(Date.parse(day.generated))?{valuation:{
      day:day.date,...(live?point(live):{}),phase:r.liveAsOf?'live':'settled',generated:new Date(day.generated).toISOString(),
    }}:{}),
    cash:day?.cash??r.initial,equity:day?day.equity:r.initial,parent,
    positions:(day?.positions??[]).map(({code,name,shares,cost,close})=>({code,name,shares,cost,close})),
    ...(lists??{research}),...(current&&research.length&&!lists?{researchPhase:current.phase}:{}),
    ...(overview?.gap?{gap:overview.gap}:{}),
    ...(desk?{outcomes:executionOutcomes(r.trades),revisions:publicRevisions(fund.revisions)}:{}),
    ...(pkg.research&&src.studyIndex?{studyIndex:src.studyIndex(pkg.research)}:{}),
    trades:r.trades.filter(t=>t.shares>0&&t.price!==null).reverse()
      .map(({code,name,side,shares,price,cost,date,at})=>({code,name,side,shares,price,cost,date,at})),
    // Keep intraday estimates out of the settled series used for rankings.
    curve:series?series.slice(0,live?-1:undefined).map(row=>({date:row[0],equity:row[1],...point(row)})):
      r.curve.map(({date,equity})=>({date,equity})),modelTokens:src.modelTokens??null,
    ...(src.modelUsage?.length?{modelUsage:src.modelUsage.map(({model,calls,measured,tokens})=>({model,calls,measured,tokens}))}:{}),
  };
  // Keep the complete paginated research list if the optional journal cannot fit.
  if(selection?.length&&Buffer.byteLength(JSON.stringify(state.journal))>500000){
    state.journal.selection=[{code:'',name:'',category:'计划过大未附全表'}];
  }
  return {state,pkg};
}
function privateIdentity(dir:string,endpoint:string,machineSeed?:string){
  const path=join(dir,'device.json');mkdirSync(dir,{recursive:true,mode:0o700});
  if(!existsSync(path)){
    if(existsSync(join(dir,'outbox.sqlite')))throw Error('原身份文件缺失，请先恢复身份。');
    const basis=machineSeed??[platform(),hostname(),userInfo().uid,userInfo().username].join('/');
    const uid='u_'+hash('chivesmcp/v1/'+basis+'/'+randomBytes(24).toString('hex')).slice(0,32);
    const identity={uid,endpoint,device:randomBytes(32).toString('hex'),recovery:randomBytes(32).toString('hex')};
    writeFileSync(path,JSON.stringify(identity),{flag:'wx',mode:0o600});
  }
  const identity:Identity=JSON.parse(readFileSync(path,'utf8'));
  if(!/^u_[0-9a-f]{32}$/.test(identity.uid)||![identity.recovery,identity.device].every(x=>/^[0-9a-f]{64}$/.test(x)))
    throw Error('本机身份记录不可用，请先恢复身份。');
  return identity;
}
export class MissingMarketRecord extends Error{}
// Public snapshots are replaceable. Never discard the private outbox when a
// cached response is incomplete, even if it shares the same SQLite database.
function restoredListing(payload:unknown){
  try{
    const value=JSON.parse(String(payload)) as Page&{cachedAt:string;digest?:string};
    if(!Array.isArray(value.bots)||!Number.isSafeInteger(value.cursor)||value.cursor<0||
       !Number.isFinite(Date.parse(value.cachedAt))||(value.bots[0]?.cursor??0)>value.cursor)return;
    const ids=new Set<string>();
    let previous=Infinity;
    for(const row of value.bots){
      const id=row.uid+'/'+row.bot;
      if(!row.uid||!row.bot||ids.has(id)||!Number.isSafeInteger(row.cursor)||row.cursor<1||row.cursor>=previous)return;
      previous=row.cursor;ids.add(id);
    }
    const {bots,cursor,cachedAt,digest}=value;
    if(digest===undefined)return (bots[0]?.cursor??0)===cursor?{bots,cursor,cachedAt,legacy:true}:undefined;
    if(digest!==hash(JSON.stringify(bots)))return;
    return {bots,cursor,cachedAt};
  }catch{return;}
}

function completeSnapshot(parts:string[],value:Record<string,unknown>,compact:boolean|2=false){
  if(!value||typeof value!=='object')return false;
  if(parts[2]==='bots'&&parts.length>=5&&!parts[5]?.startsWith('history')){
    const summary=value.summary as Record<string,unknown>|undefined;
    const state=value.state as Record<string,unknown>|undefined;
    return summary?.uid===parts[3]&&summary?.bot===parts[4]&&Number.isSafeInteger(summary?.seq)&&
      Number(summary?.seq)>0&&!!value.package&&!!state&&Array.isArray(value.versions)&&
      Number.isSafeInteger(summary?.cursor)&&Number(summary?.cursor)>0&&
      Array.isArray(state.trades)&&state.trades.length===(compact?0:summary?.fills)&&
      Array.isArray(state.positions)&&state.positions.length===(compact===2?0:summary?.holdings)&&
      Array.isArray(state.research)&&state.research.length===(compact===2?0:summary?.researching)&&
      typeof summary?.version==='string'&&summary.version===state.version;
  }
  if(!Number.isSafeInteger(value.cursor)||Number(value.cursor)<0)return false;
  if(parts[5]?.startsWith('history'))return Array.isArray(value.items);
  if(parts[2]==='rankings')return Array.isArray(value.bots)&&Array.isArray(value.dates);
  return !parts[2]?.startsWith('bots')||Array.isArray(value.bots);
}

function restoredPublic(parts:string[],payload:unknown,compact:boolean|2=false){
  try{
    const value=JSON.parse(String(payload));
    if(completeSnapshot(parts,value,compact))return value;
  }catch{/* Fetch the complete record again, without a cursor. */}
}

export class MarketSync{
  private cacheGeneration=0;
  private db:DatabaseSync;
  readonly listing:MarketListing;
  private identity:Identity;
  private endpoint:string;
  private timer?:ReturnType<typeof setInterval>;
  private bulkTimer?:ReturnType<typeof setTimeout>;
  private deferredBulk=new Map<string,{seq:number;release:number}>();
  private syncing:Promise<void>|null=null;
  private closed=false;
  private registered=false;
  private interrupted=new Set<string>();
  private delta=false;
  private tradeAppend=false;
  private tradeRows=false;
  private problem='';
  private captureErrors=new Map<string,string>();
  private inflight=new Map<string,Promise<unknown>>();
  private ctrl=new AbortController();
  private readError='';
  constructor(dir:string,private source:(bot?:string)=>HostSource[],endpoint=process.env.CHIVESMCP_HUB??defaultHub,machineSeed?:string){
    const url=new URL(endpoint);
    if((url.protocol!=='https:'&&!(url.protocol==='http:'&&url.hostname==='127.0.0.1'))||url.search||url.username||url.password||url.hash)
      throw Error('市场地址必须是 HTTPS 或本机调试服务');
    this.pageCacheDir=join(dir,'cache','market-pages');
    this.endpoint=url.href.replace(/\/$/,'');
    const secret=join(dir,'secrets','market');
    this.identity=privateIdentity(secret,this.endpoint,machineSeed);
    if((this.identity.endpoint??defaultHub)!==this.endpoint)
      this.problem='市场地址与设备身份不一致，暂停上传。请恢复原服务地址，测试请使用独立数据目录。';
    this.db=new DatabaseSync(join(secret,'outbox.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS archive_upload(bot TEXT PRIMARY KEY,day TEXT NOT NULL,seq INTEGER NOT NULL,stamp TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS archive_full(bot TEXT,seq INTEGER,PRIMARY KEY(bot,seq));
      CREATE TABLE IF NOT EXISTS parts(bot TEXT PRIMARY KEY,seq INTEGER,hashes TEXT);
      CREATE TABLE IF NOT EXISTS targets(bot TEXT PRIMARY KEY,seq INTEGER,version TEXT,signature TEXT,ack INTEGER DEFAULT 0,parent TEXT);
      CREATE TABLE IF NOT EXISTS confirmed_trades(bot TEXT PRIMARY KEY,seq INTEGER,fills INTEGER,digest TEXT);
      CREATE TABLE IF NOT EXISTS pending(bot TEXT,seq INTEGER,payload TEXT,PRIMARY KEY(bot,seq));
      CREATE TABLE IF NOT EXISTS hits(bot TEXT,date TEXT,code TEXT,name TEXT,at TEXT,PRIMARY KEY(bot,date,code));
      CREATE TABLE IF NOT EXISTS public_cache(endpoint TEXT,path TEXT,payload TEXT NOT NULL,stamp TEXT NOT NULL,
        fresh INTEGER NOT NULL,PRIMARY KEY(endpoint,path));
      CREATE TABLE IF NOT EXISTS cache(path TEXT PRIMARY KEY,payload TEXT,stamp TEXT);`);
    const key='listing:'+this.endpoint;
    const stored=this.db.prepare('SELECT payload FROM cache WHERE path=?').get(key);
    // Persist revalidation independently so a quiet market never rewrites the whole list.
    const checkedKey='listing-checked:'+this.endpoint;
    const initial=stored?restoredListing(stored.payload):undefined;
    const checked=this.db.prepare('SELECT payload,stamp FROM cache WHERE path=?').get(checkedKey);
    if(initial&&checked?.payload===String(initial.cursor)&&typeof checked.stamp==='string'&&
       Date.parse(checked.stamp)>Date.parse(initial.cachedAt)&&Date.parse(checked.stamp)<=Date.now())
      initial.cachedAt=checked.stamp;
    this.listing=new MarketListing(async before=>{
      const path='/v1/bots'+(before?'?before='+before:'');
      const response=await fetch(this.endpoint+path,{headers:{...validationHeaders(this.endpoint),'X-Chives-Compact':'1'},
        signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),redirect:'error'});
      if(!response.ok)throw Error('HTTP '+response.status);
      const page=await response.json() as Page&{owners?:Record<string,{nickname:string;avatar?:string;avatarVersion?:string}>};
      for(const row of page.bots){
        const owner=page.owners?.[row.uid];
        if(owner)Object.assign(row,{nickname:owner.nickname,avatar:owner.avatar});
      }
      return page;
    },value=>{this.db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)').run(key,JSON.stringify({...value,digest:hash(JSON.stringify(value.bots))}),value.cachedAt);},
    initial,value=>{this.db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)').run(checkedKey,String(value.cursor),value.cachedAt);});
  }
  get uid(){return this.identity.uid;}
  sync(){
      this.capture(undefined,'daily');
      if(this.profileSource&&!this.saving)void this.saveProfile(this.profileSource()).catch(()=>{this.problem='用户资料同步失败，请检查用户资料。';});
  }
  start(){
    this.sync();
    this.timer=setInterval(()=>this.sync(),30_000);
    this.timer.unref();
  }
  async close(){
    clearInterval(this.timer);clearTimeout(this.bulkTimer);this.closed=true;this.ctrl.abort();
    await Promise.allSettled([this.listing.close(),this.syncing,...this.inflight.values()]);
    this.db.close();
  }
  status(){
    const rows=this.db.prepare("SELECT bot,seq,ack FROM targets WHERE signature!='withdraw' OR ack<seq ORDER BY bot").all();
    return {uid:this.uid,endpoint:this.endpoint,bots:rows,problem:[...this.captureErrors.values(),this.problem,this.readError,this.listing.unavailable?'市场列表更新失败':''].filter(Boolean).join('，'),
      pending:this.db.prepare('SELECT count(*) total FROM pending').get()?.total,active:!!this.syncing};
  }
  observe(when:Date,quotes:readonly {code:string;quote_time:string;price:number;limit_up:number}[]){
    if(this.closed)return;
    const atLimit=quotes.flatMap(q=>{
      const instant=Date.parse(q.quote_time),age=+when-instant;
      if(!Number.isFinite(q.limit_up)||q.limit_up<=0||q.price!==q.limit_up||!(age>=0&&age<=60_000))return [];
      const local=new Date(instant+8*3_600_000).toISOString(),clock=local.slice(11,19);
      if(clock<'09:25:00'||clock>'15:00:00'||(clock>'11:30:00'&&clock<'13:00:00'))return [];
      return [{code:q.code,date:local.slice(0,10),instant}];
    }).sort((a,b)=>a.instant-b.instant);
    if(!atLimit.length)return;
    let changed=false;
    for(const src of this.source()){
      if(src.fund.identity.ownerId!==this.uid||src.account.trashed)continue;
      const report=src.account.report();
      const positions=report.last?.positions??[];
      for(const {code,date,instant} of atLimit){
        const pos=positions.find(p=>p.code===code&&p.shares>0);
        if(!pos||pos.bought>date)continue;
        // The daily slot must remain available if a cached print preceded the fill.
        if(pos.bought===date&&!report.trades.some(t=>t.code===code&&t.date===date&&t.side==='买入'
          &&t.shares>0&&t.price!==null&&Date.parse(t.at)<instant))continue;
        const result=this.db.prepare('INSERT OR IGNORE INTO hits(bot,date,code,name,at) VALUES(?,?,?,?,?)')
          .run(src.fund.identity.id,date,code,pos.name||pos.code,new Date(instant).toISOString());
        changed||=result.changes>0;
      }
    }
    if(changed)this.capture();
  }
  private uploading=new Map<string,Promise<ReturnType<MarketSync['archiveStatus']>>>();
  archiveStatus(bot:string){
    const record=this.db.prepare(`SELECT t.seq,t.ack,u.seq AS requested,u.stamp FROM targets t
      LEFT JOIN archive_upload u ON t.bot=u.bot WHERE t.bot=? AND t.signature!='withdraw'`).get(bot);
    return {uid:this.uid,seq:Number(record?.seq??0),ack:Number(record?.ack??0),requested:Number(record?.requested??0),
      stamp:record?.stamp?String(record.stamp):null,problem:this.captureErrors.get(bot)??this.problem};
  }
  upload(bot:string){
    const pending=this.uploading.get(bot);
    if(pending)return pending;
    const run=async()=>{
      const before=this.archiveStatus(bot);
      await this.capture(bot,'manual');
      const fresh=this.archiveStatus(bot);
      if(fresh.requested<=before.requested||this.captureErrors.has(bot))
        throw Error(this.captureErrors.get(bot)??'当前档案不具备上传条件。');
      await this.flush(true);
      let result=this.archiveStatus(bot);
      if(result.ack<fresh.requested&&!result.problem&&!this.closed){
        await this.flush(true);result=this.archiveStatus(bot);
      }
      return result;
    };
    const task=run().finally(()=>this.uploading.delete(bot));
    this.uploading.set(bot,task);
    return task;
  }
  async capture(only?:string,mode:'change'|'daily'|'manual'='change'){
    if(this.closed)return;
    // An unavailable publication queue must never unwind a completed ledger write.
    try{await this.snapshot(only,mode);}
    catch{
      this.captureErrors.set(only??'',(only??'本机')+' 公开数据读取失败，稍后将重试。');
    }
  }
  private async snapshot(only:string|undefined,mode:'change'|'daily'|'manual'){
    const stamp=new Date().toISOString(),day=new Date(Date.parse(stamp)+8*3600000).toISOString().slice(0,10);
    const sources=this.source(only);
    const waiting:Promise<void>[]=[];
    if(!only)this.captureErrors.clear();
    for(const src of sources){
      if((only&&src.fund.identity.id!==only)||src.fund.identity.ownerId!==this.uid)continue;
      const bot=src.fund.identity.id;
      const failure=()=>{this.captureErrors.set(bot,bot+' 的公开数据尚未生成，请检查策略和本地账本。');};
      try{
        const task=src.account.trashed?undefined:src.prepare?.();
        if(!task)this.record(src,mode,stamp,day);
        else waiting.push(task.then(morning=>{
          if(this.closed)return;
          // An uninstall or strategy replacement may have occurred while fetching the daily window.
          const fresh=this.source(bot).find(x=>x.account===src.account&&x.fund.identity.ownerId===this.uid&&
            x.fund.identity.id===bot&&x.fund.strategy===src.fund.strategy);
          if(fresh)this.record(fresh,mode,stamp,day,morning);
        }).catch(failure));
      }catch{failure();}
    }
    if(waiting.length)await Promise.all(waiting);
    if(!this.closed)void this.flush(mode==='manual');
  }
  private record(src:HostSource,mode:'change'|'daily'|'manual',stamp:string,day:string,morning?:Observation){
    const bot=src.fund.identity.id;
    const prev=this.db.prepare('SELECT * FROM targets WHERE bot=?').get(bot);
    const report=src.account.report();
    if(src.account.trashed||report.status==='archived'){
      if(!prev||prev.signature==='withdraw')return;
      const seq=Number(prev.seq)+1;
      this.db.exec('BEGIN IMMEDIATE');
      try{
        this.db.prepare('INSERT INTO pending VALUES(?,?,?)').run(bot,seq,JSON.stringify({uid:this.uid,bot,seq,withdraw:true}));
        this.db.prepare("UPDATE targets SET seq=?,signature='withdraw',version='' WHERE bot=?").run(seq,bot);
        this.db.exec('COMMIT');
      }catch(e){this.db.exec('ROLLBACK');throw e;}
      return;
    }
    const ancestor=src.fund.identity.parent;
    const parent=ancestor?{uid:ancestor.publisherId,bot:ancestor.id,version:ancestor.digest}:null;
    src.account.onCommitted=()=>this.capture(bot);
    src.account.onResearch=()=>this.capture(bot);
    const {state:core,pkg}=publishable(src,parent,report,src.workbench?.(morning));
    const hits=this.db.prepare('SELECT date,code,name,at FROM hits WHERE bot=? ORDER BY date,at,code').all(bot);
    const state={...core,hits};
    checkLedger(state);
    // An unchanged price check alone must not append a full portfolio every minute.
    const signature=hash(JSON.stringify({...state,valuation:state.valuation&&{
      day:state.valuation.day,phase:state.valuation.phase,weight:state.valuation.weight,count:state.valuation.count,benchmark:state.valuation.benchmark,
    }}));
    this.captureErrors.delete(bot);
    const daily=mode==='daily'&&!this.db.prepare('SELECT 1 FROM archive_upload WHERE bot=? AND day=?').get(bot,day);
    const full=mode==='manual'||daily;
    if(prev?.signature===signature&&!full)return;
    const seq=Number(prev?.seq??0)+1;
    const payload=JSON.stringify({uid:this.uid,bot,seq,stamp:new Date().toISOString(),state,
      ...(full||state.version!==prev?.version?{package:pkg}:{})});
    const stored=storedEvent(payload);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO pending VALUES(?,?,?)').run(bot,seq,stored);
      if(full){
        this.db.prepare('INSERT OR REPLACE INTO archive_upload VALUES(?,?,?,?)').run(bot,day,seq,stamp);
        this.db.prepare('INSERT INTO archive_full VALUES(?,?)').run(bot,seq);
      }
      this.db.prepare(`INSERT INTO targets(bot,seq,version,signature,parent) VALUES(?,?,?,?,?)
        ON CONFLICT(bot) DO UPDATE SET seq=excluded.seq,version=excluded.version,signature=excluded.signature`)
        .run(bot,seq,state.version,signature,JSON.stringify(parent));
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  private async post(path:string,body:string){
    const large=path==='/v1/events'&&Buffer.byteLength(body)>=64*1024;
    const packed=large?await packEvent(body,{level:1}):null;
    const wire=packed&&packed.length<Buffer.byteLength(body)?new Uint8Array(packed):body;
    const encoding:Record<string,string>=typeof wire==='string'?{}:{'Content-Encoding':'gzip'};
    const res=await fetch(this.endpoint+path,{method:'POST',signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(9000)]),
      redirect:'error',headers:{...validationHeaders(this.endpoint),'Content-Type':'application/json','Authorization':'Bearer '+this.identity.device,...encoding},body:wire});
    if(!res.ok&&path==='/v1/profile'){
      const messages:Record<string,string>={nick_taken:'该昵称已被他人注册，请更换一个。',email_taken:'该邮箱已被他人注册，请更换一个。',phone_taken:'该手机号码已被他人注册，请更换一个。',phone_invalid:'请填写有效的手机号码。',email_invalid:'请填写有效的邮箱。'};
      throw Error(messages[(await res.json() as {error:string}).error]??'服务器未确认注册，请稍后重试。');
    }
    if(!res.ok)throw Error('同步未成功 · HTTP '+res.status);
    return await res.json() as {ack?:number;registered?:boolean;tradeAppend?:boolean;tradeRows?:number;delta?:number;withdrawn?:Record<string,number>};
  }
  flush(verifyDevice=false){
    if(this.syncing)return this.syncing;
    if(this.closed||(this.identity.endpoint??defaultHub)!==this.endpoint)return Promise.resolve();
    const pending=!!this.db.prepare('SELECT 1 FROM pending LIMIT 1').get();
    // Explicit checks must detect a migrated identity even on an empty queue.
    // Anonymous readers with no published ledger never register a device here.
    if(!pending&&(!verifyDevice||!this.db.prepare('SELECT 1 FROM targets WHERE ack>0 LIMIT 1').get()))return Promise.resolve();
    this.syncing=this.drain(verifyDevice).catch(e=>{
      if(e instanceof Error&&e.message==='同步未成功 · HTTP 403'){
        this.registered=false;
        this.problem='服务器拒绝本机写入（HTTP 403）。如已换机，请暂停旧机 Bot，改在新机运行。否则请核对身份恢复记录。';
      }else this.problem=e instanceof Error&&e.message.startsWith('同步')?e.message:
        pending?'官方市场暂不可达，公开记录已在本地排队。':'官方市场暂不可达，未能确认本机写入权限。';
    }).finally(()=>{this.syncing=null;this.scheduleBulkFlush();});
    return this.syncing;
  }
  async ideaCard(target:{author:string;bot:string;version:string},card?:object){
    if(card){
      if(this.closed||this.uid!==target.author||(this.identity.endpoint??defaultHub)!==this.endpoint)throw Error('identity');
      await this.register();
      return this.post('/v1/ideas',JSON.stringify({uid:this.uid,bot:target.bot,version:target.version,card})) as Promise<{recorded?:string}>;
    }
    const response=await fetch(this.endpoint+'/v1/ideas?'+new URLSearchParams(target),{
      headers:validationHeaders(this.endpoint),redirect:'error',signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)])});
    if(!response.ok)throw Error('摘要服务暂不可用');
    return response.json() as Promise<{card:unknown}>;
  }
  async follow(author:string,bot:string,enabled:boolean){
    if(this.closed||(this.identity.endpoint??defaultHub)!==this.endpoint)throw Error('identity');
    await this.register();
    return this.post('/v1/follow',JSON.stringify({uid:this.uid,author,bot,enabled}));
  }
  async discussion(target:{author:string;bot:string;version:string},vote?:{topic:string;choice:string}){
    if(vote){
      if(this.closed||(this.identity.endpoint??defaultHub)!==this.endpoint)throw Error('identity');
      await this.register();
      return this.post('/v1/discussion',JSON.stringify({...target,...vote,uid:this.uid}));
    }
    const response=await fetch(this.endpoint+'/v1/discussion?'+new URLSearchParams(target),{
      headers:validationHeaders(this.endpoint),redirect:'error',
      signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)])});
    if(!response.ok)throw Error('HTTP '+response.status);
    return response.json();
  }
  private saving=false;
  profileSource?:()=>{name:string;email:string;phone:string;avatar:string};
  async saveProfile(p:{name:string;email:string;phone:string;avatar:string},manual=false){
    if(this.saving)throw Error('正在同步资料，请稍后重试。');
    if((this.identity.endpoint??defaultHub)!==this.endpoint)throw Error('身份与服务器不匹配');
    const name=p.name.normalize('NFKC').trim()||'无名老韭菜'+this.uid.slice(-4);
    const key='profile:'+this.uid;
    const signature=hash(JSON.stringify([name,p.email,p.phone,p.avatar]));
    if(this.db.prepare('SELECT payload FROM cache WHERE path=?').get(key)?.payload===signature){
      if(manual)await this.register(true);
      return name;
    }
    this.saving=true;
    try{
      let avatar=p.avatar;
      if(avatar){
        const raw=Buffer.from(avatar.split(',')[1]!,'base64');
        if(!avatar.startsWith('data:image/png;')||raw.readUInt32BE(16)>100||raw.readUInt32BE(20)>100){
          const dir=mkdtempSync(join(tmpdir(),'chives-avatar-'));
          try{
            const file=join(dir,'original'),out=join(dir,'small.png');
            writeFileSync(file,raw,{mode:0o600});
            execFileSync('/usr/bin/sips',['-s','format','png','-z','100','100',file,'--out',out],{timeout:5000});
            avatar='data:image/png;base64,'+readFileSync(out).toString('base64');
          }finally{rmSync(dir,{recursive:true,force:true});}
        }
      }
      await this.register();
      const result=await this.post('/v1/profile',JSON.stringify({uid:this.uid,name,email:p.email,phone:p.phone,avatar}));
      if(!result.registered)throw Error('注册未确认');
      this.db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)').run(key,signature,new Date().toISOString());
      this.listing.invalidate();
      return name;
    }finally{this.saving=false;}
  }
  private async register(force=false){
    if(force||!this.registered){
      const r=await this.post('/v1/devices',JSON.stringify({uid:this.uid,recoveryHash:hash(this.identity.recovery)}));
      if(!r.registered)throw Error('同步身份未确认');
      this.delta=r.delta===1;
      for(const [bot,seq] of Object.entries(r.withdrawn??{})){
        if(Number.isSafeInteger(seq))this.db.prepare("UPDATE targets SET signature='withdraw',version='' WHERE bot=? AND seq=? AND ack=?").run(bot,seq,seq);
      }
      this.tradeAppend=r.tradeAppend===true;
      this.tradeRows=r.tradeRows===1;
      this.registered=true;
    }
  }
  private scheduleBulkFlush(){
    clearTimeout(this.bulkTimer);
    if(this.closed||!this.deferredBulk.size)return;
    const now=Date.now();
    const future=Array.from(this.deferredBulk.values(),row=>row.release).filter(release=>release>now);
    if(!future.length)return;
    this.bulkTimer=setTimeout(()=>void this.flush(),Math.min(...future)-now);
    this.bulkTimer.unref();
  }

  private async drain(verifyDevice=false){
    await this.register(verifyDevice);
    const failed=new Map<string,string>();
    // Select only each ledger's first unconfirmed event. Give every waiting bot a
    // turn before taking another event from a bot with a long offline backlog.
    const served=new Set<string>();
    // If a bounded outage stopped the prior pass, try the untouched ledgers
    // first. A single ledger always remains eligible on its next flush.
    let consecutiveFailures=0;
    const deferred=new Set(this.interrupted);
    const bulkDelayed=new Set<string>();
    const next=this.db.prepare(`SELECT bot,seq,payload FROM pending
      WHERE bot NOT IN (SELECT value FROM json_each(?))
      ORDER BY rowid LIMIT 1`);
    const other=this.db.prepare('SELECT 1 FROM pending WHERE bot<? UNION ALL SELECT 1 FROM pending WHERE bot>? LIMIT 1');
    while(!this.closed){
      let row=next.get(JSON.stringify([...failed.keys(),...served,...deferred,...bulkDelayed])) as QueueItem|undefined;
      if(!row&&deferred.size){
        for(const bot of deferred)this.interrupted.delete(bot);
        deferred.clear();
        row=next.get(JSON.stringify([...failed.keys(),...served,...bulkDelayed])) as QueueItem|undefined;
      }
      if(!row){
        if(!served.size)break;
        served.clear();
        continue;
      }
      const full=!!this.db.prepare('SELECT 1 FROM archive_full WHERE bot=? AND seq=?').get(row.bot,row.seq);
      let r;
      // Older installations can have unsent revisions in the durable queue.
      // Never transmit a rejected package or renumber its ledger.
      let body:string;
      let hashes='',withdraw=false,hasTrades=false;
      let confirmed:{fills:number;digest:string}|undefined;
      try{
        body=typeof row.payload==='string'?row.payload:
          gunzipSync(row.payload,{maxOutputLength:localLimit}).toString('utf8');
      }catch{
        failed.set(row.bot,'待上报压缩记录无法读取，已保留原记录，请核对本地备份。');
        continue;
      }
      try{
        const event=JSON.parse(body);
        if(!event||typeof event!=='object'||Array.isArray(event))throw Error('invalid event');
        withdraw=event.withdraw===true;
        if(withdraw){
          body=JSON.stringify({uid:this.uid,bot:row.bot,seq:row.seq});
        }else{
        for(const [key,value] of Object.entries(event)){
          if(key==='package')checkPublicRules(value);
          else if(key==='state')checkLedger(event.state);
          else checkScalar(eventFields,key,value);
        }
        const current=Object.fromEntries(Object.entries(event.state??{}).map(([k,v])=>[k,hash(JSON.stringify(v))]));
        hashes=JSON.stringify(current);
        const prior=this.db.prepare('SELECT hashes FROM parts WHERE bot=? AND seq=?').get(row.bot,row.seq-1);
        if(!full&&this.delta&&prior){
          const old=JSON.parse(String(prior.hashes));
          const same=Object.keys(current).filter(k=>k!=='trades'&&current[k]===old[k]);
          if(same.length){event.unchanged=same;for(const k of same)delete event.state[k];}
        }
        const trades=event.state?.trades;
        if(Array.isArray(trades)&&trades.length){
          confirmed={fills:trades.length,digest:hash(JSON.stringify(trades))};
          const base=this.db.prepare('SELECT fills,digest FROM confirmed_trades WHERE bot=? AND seq=?')
            .get(row.bot,row.seq-1) as {fills:number;digest:string}|undefined;
          if(!full&&this.tradeAppend&&base&&base.fills>0&&base.fills<=trades.length){
            const prefix=base.fills===trades.length?confirmed.digest:hash(JSON.stringify(trades.slice(0,base.fills)));
            if(prefix===base.digest){
              event.tradeBase=base.fills;
              event.state.trades=trades.slice(base.fills);
            }
          }
          // Negotiate compact positional rows only on the wire. Keep the original
          // durable event intact, including when the server cannot accept it.
          if(this.tradeRows&&event.state.trades.length>=40000){
            const fields=['code','name','shares','price','cost','date','at','side'];
            event.tradeRows=event.state.trades.map((row:Record<string,unknown>)=>{
              if(Object.keys(row).length!==fields.length||!fields.every(k=>Object.hasOwn(row,k)))
                throw Error('invalid trade');
              return fields.map(k=>row[k]);
            });
            event.state.trades=[];
          }
        }
        hasTrades=Boolean(event.state?.trades?.length||event.tradeRows?.length);
        // Send only the checked object, never the original bytes with shadowed JSON keys.
        body=JSON.stringify(event);
        }
      }catch{
        failed.set(row.bot,'待上报策略或账本未通过本机隐私检查，已保留原记录并暂停该 Bot 上报。');
        continue;
      }
      if(!verifyDevice&&!withdraw&&!hasTrades&&Buffer.byteLength(body)>=128*1024){
        let wait=this.deferredBulk.get(row.bot);
        if(wait?.seq!==row.seq){
          // Distribute large research-only reports across clients, while other
          // ledgers can continue sending trades and withdrawal events.
          const delay=1000+Number.parseInt(hash(this.uid+'/'+row.bot+'/'+row.seq).slice(0,4),16)%7001;
          wait={seq:row.seq,release:Date.now()+delay};
          this.deferredBulk.set(row.bot,wait);
        }
        if(wait.release>Date.now()){bulkDelayed.add(row.bot);continue;}
      }
      this.deferredBulk.delete(row.bot);
      try{r=await this.post(withdraw?'/v1/withdraw':'/v1/events',body);}
      catch(e){
        // Preserve ordering per bot. A single rejected record cannot block another bot.
        if(e instanceof Error&&/HTTP (400|409|413|422)$/.test(e.message)){
          failed.set(row.bot,e.message.endsWith('413')
            ?'账本笔数或单次上传大小超出市场限制，待传记录已保留，其他 Bot 可继续同步（HTTP 413）'
            :e.message);continue;
        }
        // Authentication and rate limits apply to the whole device. Do not
        // amplify them by probing each Bot. Two consecutive transport failures
        // also stop this pass, but other ledgers get priority on the next one.
        if(this.closed||(e instanceof Error&&/HTTP (?!408|5[0-9]{2})[0-9]{3}$/.test(e.message)))throw e;
        const notice=e instanceof Error&&/^同步未成功 · HTTP [0-9]{3}$/.test(e.message)
          ?e.message:'市场响应中断，记录已保留，稍后重试。';
        failed.set(row.bot,notice);
        this.interrupted.add(row.bot);
        if(++consecutiveFailures>=2)break;
        continue;
      }
      consecutiveFailures=0;
      if(r?.ack!==row.seq){failed.set(row.bot,'同步回执与本机序号不一致');continue;}
      // Count arrivals during the request, without scanning a single-bot backlog.
      if(served.size||other.get(row.bot,row.bot))served.add(row.bot);
      this.db.exec('BEGIN IMMEDIATE');
      try{
        if(withdraw)this.db.prepare('DELETE FROM parts WHERE bot=?').run(row.bot);
        else this.db.prepare('INSERT OR REPLACE INTO parts VALUES(?,?,?)').run(row.bot,row.seq,hashes);
        if(confirmed)this.db.prepare('INSERT OR REPLACE INTO confirmed_trades VALUES(?,?,?,?)')
          .run(row.bot,row.seq,confirmed.fills,confirmed.digest);
        this.db.prepare('UPDATE targets SET ack=? WHERE bot=?').run(row.seq,row.bot);
        this.db.prepare('DELETE FROM pending WHERE bot=? AND seq=?').run(row.bot,row.seq);
        this.db.prepare('DELETE FROM archive_full WHERE bot=? AND seq=?').run(row.bot,row.seq);
        this.listing.invalidate();
        this.cacheGeneration++;
        this.db.prepare('UPDATE public_cache SET fresh=0 WHERE endpoint=? AND fresh=1').run(this.endpoint);
        this.db.exec('COMMIT');
      }catch(e){this.db.exec('ROLLBACK');throw e;}
    }
    this.problem=[...failed].map(([bot,msg])=>bot+' '+msg).join('，');
  }
  async positionPage(path:string,after:string|null,seq:string|null){
    if(path.split('/').length!==5||(after===null)!==(seq===null)||
      (after!==null&&(!/^[1-9][0-9]{0,4}$/.test(after)||!Number.isSafeInteger(Number(seq))||String(Number(seq))!==seq)))
      throw new RangeError('持仓分页参数无效');
    const {summary,state,cachedAt,offline}=await this.read(path) as {
      summary:{seq:number;holdings:number};state:{positions:unknown[];valuation?:unknown};cachedAt?:string;offline?:boolean;
    };
    if(seq!==null&&Number(seq)!==summary.seq)throw new RangeError('持仓已更新，请从首页重新读取');
    const start=Number(after),total=state.positions.length;
    if(total!==summary.holdings||start%50!==0||(start>0&&start>=total))throw new RangeError('持仓页码无效');
    const end=Math.min(start+50,total);
    return {summary,cachedAt,offline,state:{positions:state.positions.slice(start,end),valuation:state.valuation??null},
      positionPage:{total,first:total?start+1:null,last:end||null,next:end<total?end:null}};
  }
  async agentRead(path:string,boundary:number|null,filter:{code?:string;date?:string;side?:string}={}){
    const filtered=Object.keys(filter).length>0;
    if(filtered&&(path.split('/').length!==5||
      (filter.code!==undefined&&!/^[a-zA-Z0-9._:-]{1,28}$/.test(filter.code))||
      (filter.side!==undefined&&!['买入','卖出'].includes(filter.side))||
      (filter.date!==undefined&&(!/^\d{4}-\d{2}-\d{2}$/.test(filter.date)||
        !Number.isFinite(Date.parse(filter.date))||new Date(filter.date).toISOString().slice(0,10)!==filter.date)))){
      throw new RangeError('仅支持按证券代码、成交方向或日期筛选完整账本');
    }
    const result=await this.read(path) as {items?:{seq:number;trades:unknown[]}[];state?:{trades:unknown[]}};
    const slice=(trades:unknown[])=>{
      const total=trades.length,end=boundary===null?total:boundary-1;
      if(!Number.isSafeInteger(end)||end<0||end>total)throw new RangeError('成交页码超出范围');
      const start=Math.max(0,end-50);
      return {trades:trades.slice(start,end),tradePage:{total,first:end?start+1:null,last:end||null,next:start?start+1:null}};
    };
    if(result.items){
      const seq=result.items[0]?.seq;
      if(boundary!==null&&(!seq||!path.endsWith('/history?before='+(seq+1))))throw new RangeError('请指定上报序号加一');
      const items=(boundary===null?result.items:result.items.slice(0,1)).map(item=>({...item,...slice(item.trades)}));
      return {...result,items,...(boundary===null?{}:{next:seq&&seq>1?seq:null})};
    }
    if(!result.state)throw new RangeError('请指定公开 Bot');
    const ledger=result.state.trades;
    if(filtered){
      const code=filter.code?.toUpperCase();
      const matches=ledger.filter(item=>{
        const t=item as {code:string;date:string;side:string};
        return (!code||t.code.toUpperCase()===code)&&(!filter.date||t.date===filter.date)&&(!filter.side||t.side===filter.side);
      });
      const {summary,cachedAt,offline}=result as {summary:unknown;cachedAt?:string;offline?:boolean};
      const {tradePage,trades}=slice(matches);
      return {summary,cachedAt,offline,state:{trades},tradePage,tradeFilter:filter,ledgerTotal:ledger.length};
    }
    const {tradePage,trades}=slice(ledger);
    if(boundary!==null){
      const {summary,cachedAt,offline}=result as {summary:unknown;cachedAt?:string;offline?:boolean};
      return {summary,cachedAt,offline,state:{trades},tradePage};
    }
    return {...result,state:{...result.state,trades},tradePage};
  }
  private browserViews=new Map<string,number>();
  private rememberPrefix(path:string,cursor:number,fills:number){
    const key=path+'#'+cursor;
    this.browserViews.delete(key);
    this.browserViews.set(key,fills);
    if(this.browserViews.size>256)this.browserViews.delete(this.browserViews.keys().next().value!);
  }
  async browserRead(path:string,refresh:boolean,known:string|null,fills:string|null,version?:string|null,compact:boolean|2=false){
    const result=await this.read(path,refresh,compact) as {
      summary?:{cursor:number;fills:number;version:string};package?:unknown;state?:{trades:unknown[]};cachedAt?:string;offline?:boolean};
    const cursor=result.summary?.cursor;
    if(!cursor||path.split('/').length!==5)return result;
    const trades=result.state?.trades;
    if(!compact&&Array.isArray(trades)&&trades.length===result.summary?.fills){
      this.rememberPrefix(path,cursor,trades.length);
    }
    if(String(cursor)===known)return {unchanged:cursor,cachedAt:result.cachedAt,offline:!!result.offline};
    const count=known&&this.browserViews.get(path+'#'+known);
    if(!compact&&count&&String(count)===fills&&cursor>Number(known)&&Array.isArray(trades)&&
        trades.length===result.summary?.fills&&trades.length>=count){
      const delta={...result,appendTo:Number(known),state:{...result.state,trades:trades.slice(count)}};
      if(version&&version===result.summary.version)delete delta.package;
      return delta;
    }
    return result;
  }
  private pageCacheDir:string;

  private cacheMarketPage(file:string,result:{page:Page;cachedAt:string}){
    try{
      const payload=JSON.stringify(result);
      if(Buffer.byteLength(payload)>2_000_000)return;
      mkdirSync(this.pageCacheDir,{recursive:true,mode:0o700});
      const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
      try{
        writeFileSync(temp,payload,{mode:0o600});
        renameSync(temp,file);
      }finally{rmSync(temp,{force:true});}
      const entries=readdirSync(this.pageCacheDir)
        .filter(name=>/^[a-f0-9]{64}\.json$/.test(name))
        .map(name=>{const path=join(this.pageCacheDir,name);return {path,time:statSync(path).mtimeMs};})
        .sort((a,b)=>b.time-a.time);
      for(const entry of entries.slice(32))rmSync(entry.path,{force:true});
    }catch{/* Cache failure must never interrupt an online read. */}
  }

  async readMarketAvatar(uid:string,version:string){
    const response=await fetch(this.endpoint+'/v2/market/avatar/'+uid+'/'+version,{
      headers:validationHeaders(this.endpoint),redirect:'error',
      signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),
    });
    if(response.status===404)throw new MissingMarketRecord();
    if(!response.ok)throw Error('头像暂不可用');
    const {avatar}=await response.json() as {avatar?:string};
    if(typeof avatar!=='string'||avatar.length>80_000||!avatar.startsWith('data:image/png;base64,')||
       hash(avatar)!==version)throw Error('头像响应无效');
    return Buffer.from(avatar.slice('data:image/png;base64,'.length),'base64');
  }

  async readCreatorUpdates(author:string){
    const response=await fetch(this.endpoint+'/v2/market/creator-updates?'+new URLSearchParams({author}),{
      headers:validationHeaders(this.endpoint),redirect:'error',
      signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),
    });
    if(!response.ok)throw Error('公开策略更新暂不可用');
    return await response.json();
  }

  async readMarketIdeas(before?:string){
    const response=await fetch(this.endpoint+'/v2/market/ideas'+(before?'?'+new URLSearchParams({before}):''),{
      headers:validationHeaders(this.endpoint),redirect:'error',
      signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),
    });
    if(!response.ok)throw Error('公开观点验证暂不可用');
    return await response.json();
  }

  async readMarketHoldings(query:string){
    const response=await fetch(this.endpoint+'/v2/market/holdings?'+new URLSearchParams({q:query}),{
      headers:validationHeaders(this.endpoint),redirect:'error',
      signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),
    });
    if(!response.ok)throw Error('模拟持仓统计暂不可用');
    return await response.json();
  }

  async readSiteLedger(uid:string,bot:string,section:'trades'|'activity'|'hits'|'research'|'plans'|'positions'|'info'|'archive'|'report'|'rating'|'timeline'|'honors',params:URLSearchParams){
    const response=await fetch(this.endpoint+'/v2/market/bots/'+uid+'/'+bot+'/'+section+'?'+params,{
      headers:validationHeaders(this.endpoint),redirect:'error',
      signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),
    });
    if(response.status===404)throw new MissingMarketRecord();
    if(response.status===409)return null;
    if(!response.ok)throw Error('市场成交暂不可用');
    return await response.json();
  }

  async readMarketPage(query:URLSearchParams,cacheOnly=false){
    const privatePage=query.has('following');
    if(privatePage){
      if((this.identity.endpoint??defaultHub)!==this.endpoint)throw Error('identity');
      query.delete('following');query.set('viewer',this.uid);
    }
    query.sort();
    const key=query.toString();
    const route='/v2/market/bots';
    const file=join(this.pageCacheDir,hash(this.endpoint+route+'?avatar_refs=1&'+key)+'.json');
    let cached:{page:Page;cachedAt:string}|undefined;
    try{
      if(statSync(file).size<=2_000_000){
        const value=JSON.parse(readFileSync(file,'utf8'));
        if(Array.isArray(value.page?.bots)&&value.page.bots.length<=100&&
           Number.isSafeInteger(value.page.cursor)&&Number.isFinite(Date.parse(value.cachedAt))&&
           (value.page.next===null||Number.isSafeInteger(value.page.next)))cached=value;
      }
    }catch{/* Missing or corrupt cache. */}
    if(cacheOnly)return cached?{...cached.page,cachedAt:cached.cachedAt,offline:true}:null;
    try{
      const upstream=new URLSearchParams(query);
      upstream.set('avatar_refs','1');
      if(cached&&!query.has("limit"))upstream.set('known',String(cached.page.cursor));
      const response=await fetch(this.endpoint+route+'?'+upstream,{
        headers:{...validationHeaders(this.endpoint),...(privatePage?{Authorization:'Bearer '+this.identity.device}:{})},redirect:'error',
        signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),
      });
      if(response.status===409){
        try{rmSync(file,{force:true});}catch{/* Optional cache. */}
        return null;
      }
      if(!response.ok)throw Error('市场暂不可用');
      const value=await response.json() as Omit<Page,'cursor'>&{unchanged?:number;revision:number;available?:string[];dates?:string[];calendarThrough?:string;owners?:Record<string,{nickname:string;avatar?:string;avatarVersion?:string}>};
      if(cached&&value.unchanged===cached.page.cursor)return {...cached.page,cachedAt:cached.cachedAt};
      if(!Number.isSafeInteger(value.revision)||!Array.isArray(value.bots)||value.bots.length>100||
        !(value.next===null||Number.isSafeInteger(value.next)))throw Error('市场分页响应异常');
      const bots=value.bots.map(row=>({...row,...value.owners?.[row.uid]}));
      const result={page:{cursor:value.revision,bots,next:value.next},cachedAt:new Date().toISOString()};
      this.cacheMarketPage(file,result);
      return {...result.page,cachedAt:result.cachedAt};
    }catch(error){
      if(!cached)throw error;
      return {...cached.page,cachedAt:cached.cachedAt,offline:true};
    }
  }

  async allShareHistory(){
    if(this.closed||(this.identity.endpoint??defaultHub)!==this.endpoint)throw Error('identity');
    const response=await fetch(this.endpoint+'/v1/benchmark/H00985?viewer='+this.identity.uid,{
      headers:{...validationHeaders(this.endpoint),Authorization:'Bearer '+this.identity.device},
      redirect:'error',signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(6000)]),
    });
    if(!response.ok)throw Error('市场全收益收盘数据待更新');
    return response.json();
  }

  async read(upstreamPath:string,refresh=false,compactMode:boolean|2=false):Promise<unknown>{
    const compact=Boolean(compactMode);
    let path=upstreamPath;
    if(!/^\/v1\/(?:bots\?before=[1-9][0-9]{0,15}|bots(?:\/u_[a-f0-9]{32}\/[a-z][a-z0-9_]{0,31}(?:\/[0-9a-f]{64}|\/history(?:\?before=[1-9][0-9]{0,15})?)?)?|rankings|health)$/.test(path))throw Error('无效的市场查询');
    const cached=this.db.prepare('SELECT payload,stamp,fresh FROM public_cache WHERE endpoint=? AND path=?');
    const parts=path.split('/');
    if(compact)path+='?compact='+(compactMode===2?'2':'1');
    const row=cached.get(this.endpoint,path);
    const prior=row?restoredPublic(parts,row.payload,compactMode):undefined;
    const age=Date.now()-Date.parse(String(row?.stamp));
    if(prior&&!refresh&&row?.fresh&&age>=0&&age<3000)return {...prior,cachedAt:row.stamp};
    if(this.inflight.has(path))return this.inflight.get(path);
    const generation=this.cacheGeneration;
    const op=(async()=>{
      try{
        const cursor=prior?.summary?.cursor;
        const known=parts[2]==='bots'&&parts.length===5&&Number.isSafeInteger(cursor)&&cursor>0?cursor:null;
        const previous=prior?.state?.trades;
        const reuse=!compact&&known&&Array.isArray(previous)&&previous.length>0&&previous.length===prior.summary.fills;
        const tail=reuse?'&fills='+previous.length+'&version='+encodeURIComponent(prior.summary.version):'';
        const r=await fetch(this.endpoint+path+(known?(compact?'&':'?')+'known='+known+tail:''),{headers:validationHeaders(this.endpoint),signal:AbortSignal.any([this.ctrl.signal,AbortSignal.timeout(5000)]),redirect:'error'});
        if(r.status===404||r.status===410){
          // A confirmed removal is distinct from an interrupted download.
          this.db.prepare('DELETE FROM public_cache WHERE endpoint=? AND (path=? OR instr(path,?)=1)')
            .run(this.endpoint,path,path+'/');
          throw new MissingMarketRecord('该公开记录或策略版本已不可用，请刷新市场。');
        }
        if(!r.ok)throw Error('HTTP '+r.status);
        const result=await r.json() as Record<string,unknown>;
        const appended=known&&result.appendTo===known;
        if(known&&result.unchanged===known&&result.uid===parts[3]&&result.bot===parts[4]){
          const stamp=new Date().toISOString();
          this.db.prepare('UPDATE public_cache SET stamp=?,fresh=? WHERE endpoint=? AND path=?')
            .run(stamp,Number(generation===this.cacheGeneration),this.endpoint,path);
          this.readError='';
          return {...prior,cachedAt:stamp};
        }
        if(parts[2]==='bots'&&parts.length>=5&&!parts[5]?.startsWith('history')){
          const summary=result.summary as Record<string,unknown>|undefined;
          if('appendTo' in result){
            const state=result.state as {trades?:unknown[];version?:string}|undefined;
            if(!reuse||result.appendTo!==known||!Array.isArray(state?.trades)||
              summary?.fills!==previous.length+state.trades.length||Number(summary?.seq)<=prior.summary.seq||
              !Number.isSafeInteger(summary?.cursor)||Number(summary?.cursor)<=known||
              state.version!==summary.version)throw Error('成交增量与本机记录不符');
            if(!result.package&&summary.version===prior.summary.version)result.package=prior.package;
            state.trades=previous.concat(state.trades);
            delete result.appendTo;
          }
          if(Number(summary?.seq)<Number(prior?.summary?.seq??0))throw Error('详情版本倒退');
        }else if(Number(result.cursor)<Number(prior?.cursor??0))throw Error('公开记录版本倒退');
        if(!completeSnapshot(parts,result,compactMode))throw Error('公开记录不完整');
        const stamp=new Date().toISOString();
        this.db.prepare('INSERT OR REPLACE INTO public_cache(endpoint,path,payload,stamp,fresh) VALUES(?,?,?,?,?)')
          .run(this.endpoint,path,JSON.stringify(result),stamp,Number(generation===this.cacheGeneration));
        // A browser tab may outlive the local process. Restore its verified
        // prefix only after the hub delta passed validation and was persisted.
        if(appended&&reuse)this.rememberPrefix(path,known,previous.length);
        this.readError='';
        return {...result,cachedAt:stamp};
      }catch(e){
        if(e instanceof MissingMarketRecord)throw e;
        this.readError='市场数据暂不可用';
        if(row&&prior){
          this.db.prepare('UPDATE public_cache SET fresh=0 WHERE endpoint=? AND path=?').run(this.endpoint,path);
          return {...prior,cachedAt:row.stamp,offline:true};
        }
        throw Error('暂时无法读取官方市场，请检查网络后重试。');
      }
    })();
    this.inflight.set(path,op);
    try{return await op;}finally{this.inflight.delete(path);}
  }
  async cloneSpec(uid:string,bot:string,version:string){
    if(!/^u_[a-f0-9]{32}$/.test(uid)||!/^[a-z][a-z0-9_]{0,31}$/.test(bot)||!/^[a-f0-9]{64}$/.test(version))throw Error('请指定要克隆的公开策略版本。');
    const reply=await this.read('/v1/bots/'+uid+'/'+bot+'/'+version) as {package:unknown};
    const pkg=fundPackageSchema.parse(reply.package);
    checkPublicRules(pkg);
    if(fundPackageDigest(pkg)!==version)throw Error('策略与选定版本不一致');
    return {pkg,parent:{id:pkg.id,publisherId:uid,release:pkg.release,digest:version}};
  }
}
