import {createHash} from 'node:crypto';
import {statSync} from 'node:fs';
import {join} from 'node:path';
import {marketSession} from '../dashboard/market.js';
import type {DeskInputs} from '../dashboard/desk-inputs.js';
import type {SettingsRepository} from '../store/misc.js';
import type {FundStrategy} from './catalog.js';
import {localTime,type WaveFund} from './fund.js';
import {annualSnapshot,followPrices,localStudy,type Earnings,type FollowUp} from './fund-local-study.js';
import {limitObservation} from './limit-observation.js';
import {referencePreview} from './morning-feed.js';
import {checkLive,checkDaily,checkEvents,eventKey,type WorkbenchHealth} from './workbench-health.js';
import {projectWorkbench,workbenchRows,type Observation,type ScreenSource} from './market-selection.js';
import type {SignalSource,HistoryBars,PreviousReading,Projection} from './selection-signals.js';
import {allShare} from './all-share.js';

type Report=ReturnType<WaveFund['workbenchSelection']>;
type Previous=Record<string,PreviousReading>;
type Snapshot={dailyIssue?:string;checkedThrough?:string;key:string;at:number;period:string;source:string;through:string;partial:boolean;scan?:string;
  watch?:Omit<Observation,'read'>&{rows:FollowUp[]};earnings?:Earnings;history:HistoryBars};
type Inputs={repo:string;data:string;daily:()=>string;desk:Pick<DeskInputs,'dates'|'closedDates'>;now:()=>Date;
  settings:Pick<SettingsRepository,'get'|'set'>;reader:(a:WaveFund,s:FundStrategy)=>ScreenSource;changed:(account:WaveFund)=>void};

// Leave a guard minute before auction and the afternoon open. An unknown weekday is
// treated as a possible trading day unless it is inside a verified holiday gap.
export function preparationPeriod(at:Date,dates:readonly string[]){
  const local=localTime(at),day=local.slice(0,10),time=local.slice(11),phase=marketSession(at);
  if(phase==='holiday'||dates.length&&dates[0]!<day&&day<dates.at(-1)!&&!dates.includes(day))return day+'/rest';
  if(phase==='pre_open'&&time<'09:14'||phase==='lunch_break'&&time<'12:59'||phase==='closed')return day+'/'+phase;
  return '';
}
function stamp(path:string){
  const f=statSync(path,{throwIfNoEntry:false});
  return f?[f.ino,f.size,f.mtimeMs].join('.'):'';
}
const dayNumber=(day:string)=>Number(day.replaceAll('-',''));
function views(a:WaveFund,dates:readonly string[]){
  return {trend:a.workbenchOverview(true,dates),pulse:a.workbenchOverview(false,dates),
    calendar:a.workbenchDates(),distributions:a.workbenchDistributions()};
}
type Warm={revision:string;benchmark:ReadonlyMap<string,number>;data:ReturnType<typeof views>;projection?:Projection};
function samePrices(a:Warm['benchmark'],b:Warm['benchmark']){
  return a===b||!a.size&&!b.size;
}
type Check={key:string;benchmark:Warm['benchmark'];status:WorkbenchHealth;pulse:Warm['data']['pulse'];selection:Projection};
type State={retryKey?:string;checked?:Check;events?:{key:string;distributionRevision:string;label:string;error:string};failures?:number;dailyError?:string;identity:string;previous:Previous;snapshot?:Snapshot;warm?:Warm;task?:Promise<void>;retry?:number};

export class WorkbenchPreparation {
  private states=new WeakMap<WaveFund,State>();
  private stopped=false;
  constructor(private input:Inputs){}
  stop(){this.stopped=true;}
  private state(a:WaveFund){
    const {id,version}=a.usageIdentity(),identity=id?id+'/'+version:'';
    let value=this.states.get(a);
    if(!value||identity!==value.identity){
      const snapshot=identity?this.input.settings.get<Snapshot>('fund.workbench.v1/'+identity):undefined;
      const previous=identity?this.input.settings.get<Previous>('fund.observed.v1/'+identity):undefined;
      value={identity,previous:previous??{},...(snapshot?{snapshot}:{})};
      this.states.set(a,value);
    }
    return value;
  }
  private key(report:Report,spec:FundStrategy){
    const {desk,now}=this.input;
    return JSON.stringify([report.id,report.version,report.last?.date,report.last?.snapshot,report.replayThrough,
      spec.id,spec.intraday?.version==='morning-v1'?desk.closedDates(now(),spec.intraday.limitDays):null]);
  }
  private revision(a:WaveFund){
    const dates=this.input.desk.dates;
    return [a.workbenchRevision(),dates.length,dates.at(-1),dates[0]].join('|');
  }
  private warm(a:WaveFund){
    const v=this.states.get(a)?.warm;
    if(v&&v.revision===this.revision(a)&&samePrices(v.benchmark,allShare(this.input.repo)))return v;
  }
  view(a:WaveFund){return this.warm(a)?.data;}
  private checkKey(a:WaveFund,spec:FundStrategy,state:State){
    const now=this.input.now(),time=localTime(now);
    // A minute proof expires even when the next feed does not arrive. Off hours
    // and daily strategies need only the session boundary and data revisions.
    const phase=preparationPeriod(now,this.input.desk.dates);
    const clock=spec.intraday&&!phase?time:time.slice(0,10)+(time.slice(11)>='15:30'?'/close':
      time.slice(11)>='15:00'?'/settling':phase||'/live');
    return [this.revision(a),state.snapshot?.at,clock].join('|');
  }
  // Reading settings must never initiate projection, settlement or preparation.
  status(a:WaveFund,spec:FundStrategy){
    const state=this.states.get(a);
    if(!state?.checked)return;
    const {distributionRevision:_,...result}=state.checked.status;
    return {...result,eventIssue:state.events?.error??'',current:state.checked.key===this.checkKey(a,spec,state),
      checkedThrough:state.snapshot?.checkedThrough??null,preparedAt:state.snapshot?.at??null,
      retry:state.retry??null,preparing:!!state.task};
  }
  // The supervisor samples frequently. Computing the projection is reserved for a new
  // account revision, an expiring minute reading or new daily evidence.
  inspect(a:WaveFund,spec:FundStrategy){
    const state=this.state(a),key=this.checkKey(a,spec,state);
    const hit=state.checked;
    const benchmark=allShare(this.input.repo);
    if(hit?.key===key&&samePrices(hit.benchmark,benchmark))return hit;
    const report=a.workbenchSelection();
    const {context,observation}=this.read(a,spec,report);
    const active=context.live??context.days.at(-1);
    if(!active)return;
    const reader=this.input.reader(a,spec);
    const selection=projectWorkbench(report,reader,observation,context).selection!;
    context.projected=selection;
    const pulse=this.view(a)?.pulse??a.workbenchOverview(false,this.input.desk.dates);
    const now=this.input.now(),time=localTime(now).replace('T',' ');
    const problem=checkLive(active,pulse,a.performanceSummary().fundNetAssetValue,selection);
    const event=eventKey(active,pulse,report);
    if(!state.events||state.events.key!==event||state.events.error){
      const {counts}=workbenchRows(report,reader,new URLSearchParams('group=exits&brief=1'),observation,context);
      const error=checkEvents(context,pulse,report,counts);
      const distributionRevision=createHash('sha256').update(JSON.stringify(a.workbenchDistributions())).digest('hex');
      state.events={key:event,distributionRevision,error,label:error||time+' 已核对'};
    }
    const snapshot=state.snapshot?.key===this.key(report,spec)?state.snapshot:undefined;
    const expected=this.input.desk.closedDates(now,1).at(-1);
    const ready=!!expected&&snapshot?.checkedThrough===expected;
    const pending=expected===time.slice(0,10)&&time.slice(11)<'15:30';
    const dailyIssue=state.dailyError||(ready?snapshot?.dailyIssue:pending||state.task?'':'每日资料尚未更新')||'';
    const daily=dailyIssue||(ready?expected+' 已核对':'等待收盘资料');
    const status={distributionRevision:state.events.distributionRevision,live:problem||time+' 已核对',events:state.events.label,daily,issue:problem||state.events.error,dailyIssue};
    state.checked={key,benchmark,status,pulse,selection};
    return state.checked;
  }

  // Only copy observations already produced by the live strategy. No data collection,
  // simulation or historical recalculation on this path.
  remember(a:WaveFund,spec:FundStrategy){
    const rule=spec.intraday,minute=a.workbenchContext().minute;
    if(rule?.version!=='morning-v1'||!minute||minute.minute<rule.start||minute.minute>rule.last||!minute.stocks.size)return;
    const state=this.state(a);
    if(!state.identity)return;
    const {date,minute:time,hot}=minute;
    for(const [code,values] of minute.stocks){
      state.previous[code]={date,minute:time,values,...(hot!=null?{hot}:{})};
    }
    for(const [code,last] of Object.entries(state.previous))if(Date.parse(date)-Date.parse(last.date)>31*86400000)delete state.previous[code];
    this.input.settings.set('fund.observed.v1/'+state.identity,state.previous);
  }

  private context(a:WaveFund,spec:FundStrategy,report:Report,state:State,snap?:Snapshot){
    const {desk,daily,now}=this.input;
    const context:SignalSource={...a.workbenchContext(),spec,calendar:desk.dates,daily:daily(),now:now(),
      running:a.running,version:report.version,history:snap?.history??{},earnings:snap?.earnings,previous:state.previous,
      prepared:snap?'整理于 '+localTime(new Date(snap.at)).replace('T',' ')+' · 资料截至 '+snap.through+(snap.partial?' · 部分资料缺失':''):
        '尚无匹配的整理记录，仅显示可核实的账户数据。'};
    if(snap?.scan)context.scan=snap.scan;
    return context;
  }
  read(a:WaveFund,spec:FundStrategy,report:Report){
    const state=this.state(a);
    const snap=state.snapshot?.key===this.key(report,spec)?state.snapshot:undefined;
    const context=this.context(a,spec,report,state,snap);
    const projected=state.checked?.key===this.checkKey(a,spec,state)?state.checked.selection:
      snap&&!spec.intraday?this.warm(a)?.projection:undefined;
    if(projected)context.projected=projected;
    const saved=snap?.watch;
    const observation:Observation|undefined=saved?{...saved,read:()=>saved.rows}:
      spec.intraday?.version==='morning-v1'||spec.turnaround?{codes:[],read:()=>[],ready:false,info:'尚无匹配的调研资料。'}:undefined;
    return {context,observation};
  }

  async prepare(a:WaveFund,spec:FundStrategy){
    const {now,desk,data}=this.input,at=now(),period=preparationPeriod(at,desk.dates);
    if(!period||this.stopped||a.trashed)return;
    const state=this.state(a);
    if(!state.identity||state.task)return state.task;
    const report=a.workbenchSelection('summary');
    if(!report.last)return;
    const key=this.key(report,spec);
    const expected=desk.closedDates(at,1).at(-1);
    if(!expected||report.last.date!==expected)return;
    if(state.retryKey!==key){
      state.retryKey=key;
      delete state.retry;delete state.failures;delete state.dailyError;
    }
    if(Number(state.retry)>+at)return;
    // A changing SQLite WAL is not a new session. Only a new settlement, rule
    // revision, explicit research correction or failed coverage merits a rebuild.
    const source=stamp(join(data,'fund-research-notes',report.id+'.json'));
    const prior=state.snapshot;
    if(prior?.key===key&&prior.source===source&&prior.checkedThrough===expected&&
        !prior.partial&&!prior.dailyIssue&&!state.dailyError&&prior.at<=+at){
      // The completed morning scan is an intraday event. Refresh only its receipt
      // at lunch, without repeating the settled research and history pass.
      const rule=spec.intraday,session=localTime(at).slice(0,10);
      if(rule?.version==='morning-v1'&&spec.execution&&report.id&&period.endsWith('/lunch_break')&&
          !prior.scan?.startsWith(session)&&a.workbenchContext().live?.date===session){
        const {previousScan}=await import('./minute-operation.js');
        if(this.stopped||state.snapshot!==prior||prior.scan?.startsWith(session)||period!==preparationPeriod(now(),desk.dates))return;
        const scan=previousScan(a.directory,report.id,session,rule,spec.execution);
        if(scan){
          prior.scan=scan;
          this.input.settings.set('fund.workbench.v1/'+state.identity,prior);
          delete state.checked;
          this.input.changed(a);
        }
      }
      return;
    }
    const task=this.build(a,spec,report,state,{key,source,period,at:+at,through:report.last.date,partial:false,history:{}})
      .catch(()=>{this.retry(state,'工作台资料整理失败');console.warn('[workbench] 整理暂未完成，将重试',spec.id);})
      .finally(()=>{delete state.task;});
    state.task=task;
    return task;
  }

  private retry(state:State,message:string){
    state.failures=(state.failures??0)+1;
    state.retry=+this.input.now()+Math.min(60,5*2**Math.min(4,state.failures-1))*60_000;
    state.dailyError=message;
    delete state.checked;
  }
  private async build(a:WaveFund,spec:FundStrategy,report:Report,state:State,snap:Snapshot){
    const {repo,data,now,daily,desk,settings,reader,changed}=this.input;
    const current=()=>!this.stopped&&!a.trashed&&snap.period===preparationPeriod(now(),desk.dates)&&this.state(a)===state;
    const end=snap.through,rule=spec.turnaround,minute=spec.intraday;
    const study=rule||spec.mechanical?.metrics.w17_gate?localStudy(data,a.usageIdentity(),end):undefined;
    if(study?.earnings)snap.earnings=study.earnings;
    if(minute?.version==='morning-v1'){
      const sessions=desk.closedDates(now(),minute.limitDays),prior=sessions.at(-1);
      const session=a.workbenchContext().live?.date??end;
      if(spec.execution&&report.id&&/^\d{4}-\d\d-\d\d$/.test(session)){
        const {previousScan}=await import('./minute-operation.js');
        const scan=previousScan(a.directory,report.id,session,minute,spec.execution);
        if(scan)snap.scan=scan;
      }
      if(!current())return;
      const watch=await limitObservation(repo,daily(),sessions,now(),spec.execution);
      if(!current())return;
      const rows=watch.read();
      snap.partial=!watch.ready;
      if(prior){
        snap.through=prior;
        const next=desk.dates.find(d=>d>prior);
        const refs=next?await referencePreview(repo,next,prior).catch(()=>undefined):undefined;
        if(!current())return;
        if(!refs)snap.partial=true;
        for(const row of rows){
          const m=row.evidence?.mechanicalMetrics,v=refs?.[row.code];
          if(!m||row.category!=='主板观察')continue;
          m.referenceReady=0;
          if(!v||m.latestClose!==v.prior)continue;
          if(v.missingBar)m.missingBar=dayNumber(v.missingBar);
          if(v.missingLimit)m.missingLimit=dayNumber(v.missingLimit);
          if(v.total&&v.asOf&&v.prior&&v.total>0){
            m.referenceCap=v.prior*v.total/1e8;
            m.capDay=dayNumber(v.asOf);
          }
          if(v.adv&&v.adv>0)m.avg5=v.adv/10000;
          if(v.history?.[0])m.avgYear=v.history[0]/10000;
          if(v.hit&&v.hit<=minute.limitDays&&m.referenceCap&&m.avg5&&m.avgYear)m.referenceReady=1;
        }
      }
      snap.watch={codes:watch.codes,rows,ready:watch.ready??false,touch:true,info:watch.info??''};
    }else if(rule){
      const annual=a.annualObservation(),frame=annual?annualSnapshot(annual.date,annual.stocks):study?.watch;
      if(frame&&frame.date<=end&&Date.parse(end)-Date.parse(frame.date)<=45*86400000){
        const min=spec.nativeParameters?.minimumScore??0;
        const rows=followPrices(daily(),frame,end,rule,min,true);
        snap.partial=rows.some(r=>r.price===null);
        snap.watch={codes:rows.map(r=>r.code),rows,info:'财务与估值按 '+frame.date+' 筛选，价格按 '+end+' 复核。进入观察名单不代表已下单。'};
      }else snap.partial=true;
    }
    if(!current())return;
    const fresh=a.workbenchSelection();
    if(this.key(fresh,spec)!==snap.key)return;
    const ctx=this.context(a,spec,fresh,state,snap);
    ctx.collectHistory=true;
    const watch=snap.watch;
    const result=projectWorkbench(fresh,reader(a,spec),watch?{...watch,read:()=>watch.rows}:undefined,ctx);
    const warm:Warm={revision:this.revision(a),benchmark:allShare(repo),data:views(a,desk.dates)};
    if(!spec.intraday&&result.selection)warm.projection=result.selection;
    snap.checkedThrough=end;
    const verified=minute?.version==='morning-v1'?!!watch?.ready:!!result.view?.complete&&(!rule||!!watch);
    snap.dailyIssue=checkDaily(ctx,end,warm.data.distributions,warm.data.trend,verified&&!snap.partial&&!ctx.historyFailed);
    if(snap.dailyIssue)snap.partial=true;
    if(!current())return;
    snap.at=+now();
    // Keep the better verified copy across transient provider failures, never across windows.
    if(snap.partial&&state.snapshot?.key===snap.key&&!state.snapshot.partial&&state.snapshot.through===snap.through){
      this.retry(state,snap.dailyIssue||'每日资料不完整');
      return;
    }
    settings.set('fund.workbench.v1/'+state.identity,snap);
    state.snapshot=snap;
    state.warm=warm;
    delete state.checked;
    if(snap.partial)this.retry(state,snap.dailyIssue||'每日资料不完整');
    else{delete state.retry;delete state.failures;delete state.dailyError;}
    changed(a);
  }
}
