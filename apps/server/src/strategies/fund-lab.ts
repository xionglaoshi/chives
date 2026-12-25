import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import type {SettingsRepository} from '../store/misc.js';
import {fundStrategyPython} from './fund-rule-cases.js';

type Metric={scenario?:string;depthCapacityPct?:number|null;exclusions?:{unverifiedAction?:number};annual:number;accuracy:number|null;wins:number;exits:number;drawdown:number;proxy:number;exitDays:number};
type Candidate={reserveGaps?:number;scenarios?:Record<string,Metric>;id:string;config:unknown[];hypothesis:string;reason:string;recent:Metric;full:Metric;early:Metric;stress:Metric;fullStress:Metric;worst:number;years:Metric[]};
export type Study={id?:string;instanceId?:string|null;executionMode?:'depth'|'standard';depthSource?:{start:string;through:string;schema:string;sha256:string;sessions:number;observations:number;capacityPct:Record<string,number>};strategy:string;version:string;round:number;through:string;start:string;split:string;
  proxy:boolean;baseline:Candidate;candidates:Candidate[];leader:string|null;proposal:string|null};
type Target={instanceId?:string;executionMode?:'depth'|'standard';id:string;strategy:string;version:string;native:Record<string,number>};
type State={at:string;status:'running'|'failed'|'done';error?:string;report?:Study;draft?:string;
  rejected?:string[];history:{round:number;at:string;version:string;summary:string;digest:string}[]};
const week=7*86400000;
const key=(id:string,instanceId?:string)=>'fund.lab.v1/'+(instanceId?'instances/'+instanceId+'/'+id:id);
const hash=(study:Study)=>createHash('sha256').update(JSON.stringify(study)).digest('hex');

export function verifiedEdit(study:Study){
  const c=study.candidates.find(row=>row.id===study.proposal);
  if(!c||study.proxy||c.config[1]!=='native'||c.reason!=='待独立回放')return;
  const [, ,field,value]=c.config;
  if(typeof field!=='string'||typeof value!=='number'||!Number.isFinite(value))return;
  const b=study.baseline;
  const depth=study.executionMode==='depth',source=study.depthSource;
  const capacity:Record<string,number>={standard:100,moderate:75,conservative:50,severe:25};
  if(depth&&(!source||!study.start||!study.through||source.start!==study.start||source.through!==study.through||source.schema!=='visible-book-v1'||!/^[a-f0-9]{64}$/.test(source.sha256)||
    !Number.isSafeInteger(source.sessions)||source.sessions<1||!Number.isSafeInteger(source.observations)||
    source.observations<source.sessions))return;
  for(const run of [b,c]){
    for(const name of depth?Object.keys(capacity):['ideal','standard','conservative','severe']){
      const metric=run.scenarios?.[name];
      if(depth&&(source?.capacityPct?.[name]!==capacity[name]||metric?.depthCapacityPct!==capacity[name]))return;
      if(!metric||metric.scenario!==name||!Number.isFinite(metric.annual)||metric.proxy!==0)return;
    }
    const metrics=[run.recent,run.full,run.early,run.stress,run.fullStress,...(run.years??[]),...Object.values(run.scenarios??{})];
    if((run.reserveGaps??0)!==0||metrics.some(m=>(m?.exclusions?.unverifiedAction??0)!==0))return;
  }
  if(![c.recent,c.full].every((m,i)=>{
    const prior=i===0?b.recent:b.full;
    return m.proxy===0&&m.accuracy!==null&&prior.accuracy!==null&&m.annual>prior.annual;
  })||c.recent.exitDays<10||c.worst<=0||c.early.annual<=0||
    c.fullStress.annual<=0||c.stress.annual<=0||c.years.length<2||c.years.some(y=>!y.exits||y.annual<=0))return;
  return {field,value,reason:c.hypothesis,digest:hash(study)};
}

export class FundLab{
  private process?:ReturnType<typeof spawn>|undefined;
  private timer?:NodeJS.Timeout|undefined;
  private closed=false;
  constructor(private readonly settings:Pick<SettingsRepository,'get'|'set'>,private readonly root:string,
    private readonly daily:string,private readonly now:()=>Date,private readonly targets:()=>Target[],
    private readonly propose:(target:Target,study:Study)=>string|undefined){}
  view(id:string,version:string|undefined,instanceId?:string){
    const state=this.settings.get<State>(key(id,instanceId));
    if(!state)return;
    const report=state.report?.version===version?state.report:undefined;
    return {...state,report,rejected:undefined,draft:report?state.draft:undefined,history:state.history.slice(-12).reverse(),
      next:new Date(Date.parse(state.at)+(state.status==='failed'?3600000:week)).toISOString()};
  }
  start(cutoff:()=>string|undefined){
    const tick=()=>{try{const date=cutoff();if(date)this.tick(date);}catch(error){console.warn('[fund-lab]',error);}};
    this.timer=setInterval(tick,15*60_000);
    this.timer.unref();
    tick();
  }
  stop(){this.closed=true;clearInterval(this.timer);this.process?.kill();}
  tick(through:string){
    if(this.closed||this.process)return;
    const at=this.now().toISOString();
    const pending=new Map<string,{target:Target;prior:State|undefined;round:number}>();
    for(const target of this.targets()){
      const prior=this.settings.get<State>(key(target.id,target.instanceId));
      if(prior&&prior.status!=='running'&&(!prior.report||prior.report.version===target.version)
        &&Date.parse(at)-Date.parse(prior.at)<(prior.status==='failed'?3600000:week))continue;
      pending.set(target.id,{target,prior,round:(prior?.report?.round??0)+1});
    }
    if(!pending.size)return;
    const items=Array.from(pending.values(),({target,prior,round})=>{
      const prev=prior?.report?.version===target.version?prior.report:undefined;
      const winner=prev?.candidates.find(v=>v.id===prev.leader);
      this.settings.set(key(target.id,target.instanceId),{...prior,at,status:'running',history:prior?.history??[],error:undefined});
      return {...target,round,priorThrough:prev?.through,rejected:prev?prior?.rejected:[],finding:winner?.reason,previous:winner&&winner.config[1]!=='native'?winner.config:undefined};
    });
    const child=spawn(fundStrategyPython(this.root),['-B',join(this.root,'scripts','fund_lab.py')],{
      cwd:this.root,timeout:3600000,windowsHide:true,env:{...process.env,OPENBLAS_NUM_THREADS:'1',VECLIB_MAXIMUM_THREADS:'1'}});
    this.process=child;
    const fail=(id:string,message:string)=>{
      const entry=pending.get(id);
      if(!entry||this.closed)return;
      this.settings.set(key(entry.target.id,entry.target.instanceId),{...entry.prior,history:entry.prior?.history??[],at,status:'failed',error:message});
      pending.delete(id);
    };
    child.stderr.on('data',data=>console.warn('[fund-lab]',String(data).slice(-500)));
    child.on('error',err=>console.warn('[fund-lab]',err.message));
    child.stdin.on('error',()=>{ /* close reports outstanding work */ });
    createInterface({input:child.stdout}).on('line',line=>{
      if(this.closed)return;
      try{
        const report=JSON.parse(line) as Study & {error?:string};
        if(!report.id)return;
        const entry=pending.get(report.id);
        if(!entry)return;
        const {target,prior,round}=entry;
        if(report.strategy!==target.strategy||(report.instanceId??undefined)!==target.instanceId)
          return fail(target.id,'研究实例或策略不一致');
        if(report.error)return fail(target.id,report.error);
        if((report.executionMode??'standard')!==(target.executionMode??'standard'))return fail(target.id,'历史撮合模式不一致');
        if(report.version!==target.version||report.round!==round||report.through!==through||
          !this.targets().some(t=>t.id===target.id&&t.instanceId===target.instanceId&&t.strategy===target.strategy&&
            t.version===report.version&&t.executionMode===target.executionMode&&JSON.stringify(t.native)===JSON.stringify(target.native)))return fail(target.id,'版本或日期变化，重新排队');
        const digest=hash(report);
        const best=report.candidates.find(v=>v.id===report.leader);
        const summary=best?best.hypothesis+' · '+best.reason:'本轮没有可比较的变更';
        this.settings.set(key(target.id,target.instanceId)+'/'+digest,report);
        const draft=this.propose(target,report);
        const rejected=[...new Set([...(prior?.report?.version===report.version&&prior.report.through===report.through?prior.rejected??[]:[]),
          ...report.candidates.filter(c=>!['待独立回放','保留待补证'].includes(c.reason)).map(c=>c.id)])];
        this.settings.set(key(target.id,target.instanceId),{at,status:'done',report,draft,rejected,history:[
          ...(prior?.history??[]),{round,at,version:report.version,digest,summary}]});
        pending.delete(target.id);
      }catch(error){console.warn('[fund-lab]',error);}
    });
    child.once('close',()=>{
      this.process=undefined;
      for(const id of pending.keys())fail(id,'历史输入或运行环境待核，一小时后重试');
    });
    child.stdin.end(JSON.stringify({daily:this.daily,through,items}));
  }
}
