import {randomUUID} from 'node:crypto';
import {executionPolicy,describePolicy,type ExecutionPolicy} from '../api/execution.js';
import {fundPackageSchema} from './fund-package.js';
import type {Ready,Version,Goals} from './studio-results.js';
import type {TrialSummary} from '../strategies/creation-history.js';

export function variant(base:Ready,execution:ExecutionPolicy,detail:string){
  const pkg=base.package;
  const note='\n\n本次试验生效参数（覆盖原方案对应项）　'+detail;
  return {requestId:randomUUID(),package:fundPackageSchema.parse({...pkg,guide:pkg.guide+note,
    strategy:{...pkg.strategy,execution,rules:pkg.strategy.rules+note}})};
}

// One variable per neighbour. Enforce the original constraints even after a
// winning round tightened a limit. Never increase a user budget or relax a stop.
export function neighbours(winner:Version,original:Ready,versions:Version[]){
  const p=winner.value.package.strategy.execution!,limits=original.package.strategy.execution!;
  const seen=new Set(versions.filter(v=>v.group===winner.group).map(v=>JSON.stringify(v.value.package.strategy.execution)));
  const out:{value:Ready;label:string}[]=[];
  if(winner.value.package.strategy.executor==='rotation'){
    for(const cap of [p.maxTotalPct-5,p.maxTotalPct+5]){
      const next={...p,maxTotalPct:cap};
      if(cap<30||cap>limits.maxTotalPct||seen.has(JSON.stringify(next)))continue;
      out.push({value:variant(winner.value,next,'总仓上限 '+cap+'%'),label:winner.key+' 邻域 · 总仓 '+cap+'%'});
    }
    return out;
  }
  const fields=['trailingStopPct','stopLossPct','maxHoldingSessions','maxRank','lossCooldownSessions','fixedAllocationPct'] as const;
  for(const key of fields){
    const n=p[key];
    if(!n)continue;
    const integral=key.endsWith('Sessions')||key==='maxRank';
    const delta=integral?Math.max(1,Math.round(n*.1)):Math.max(.01,Math.round(n*10)/100);
    for(const direction of [-1,1]){
      const value=Math.round((n+direction*delta)*100)/100;
      const cap=limits[key];
      if(value<=0||cap!==undefined&&(key==='lossCooldownSessions'?value<cap:value>cap))continue;
      const check=executionPolicy.safeParse({...p,[key]:value});
      if(!check.success||seen.has(JSON.stringify(check.data)))continue;
      seen.add(JSON.stringify(check.data));
      const detail=describePolicy(check.data).filter(x=>!describePolicy(p).includes(x)).join('、');
      out.push({value:variant(winner.value,check.data,detail),label:winner.key+' 邻域 · '+detail});
      if(out.length===2)return out;
    }
  }
  return out;
}

export function segmentEvidence(t:TrialSummary,benchmark:Map<string,number>){
  const d=t.daily??[];
  let up=0,down=0,flat=0,missing=0,weakReturn=1;
  for(let i=20;i<d.length;i+=20){
    const prev=d[i-20]!,end=d[i]!;
    const a=benchmark.get(prev.date),b=benchmark.get(end.date);
    if(!a||!b||!prev.equity||end.equity===null){missing++;continue;}
    const r=b/a-1;
    if(r<-.03){down++;weakReturn*=end.equity/prev.equity;}
    else if(r>.03)up++;
    else flat++;
  }
  return {benchmarkCode:'H00985' as const,up,down,flat,missing,weakPct:down?100*(weakReturn-1):null};
}

// Diagnostic only: select from the same candidate set by the earliest two
// thirds, then inspect the last third. No resetting positions at the split.
export function prefixCheck(versions:Version[],goals:Goals){
  const rows=versions.flatMap(v=>{
    const d=v.trial.daily;
    if(!d||d.length<61)return [];
    const i=Math.floor((d.length-1)*2/3);
    let top=1e6,dd=0;
    for(const row of d.slice(0,i+1)){
      if(!row.equity)return [];
      top=Math.max(top,row.equity);dd=Math.max(dd,1-row.equity/top);
    }
    const end=d[i]!,years=(Date.parse(end.date)-Date.parse(d[0]!.date))/31557600000;
    if(!(years>0))return [];
    const annual=(end.equity!/1e6)**(1/years)-1;
    return [{key:v.key,cut:end.date,tail:100*(v.trial.equity!/end.equity!-1),
      score:goals.ranking==='drawdown'?-dd:goals.ranking==='return'?annual:.8*annual-.2*dd}];
  });
  return rows.sort((x,y)=>y.score-x.score)[0];
}

// For a novice's unconstrained draft, vary a computable entry signal, not a
// change to a named security, an event date, the budget or a portfolio limit.
export function signalProbe(base:Ready){
  const pkg=base.package,s=pkg.strategy,m=s.mechanical;
  let strategy=s,label='';
  if(s.executor==='fscore'&&!s.turnaround&&s.nativeParameters?.minimumScore!==undefined){
    const old=Number(s.nativeParameters.minimumScore);
    if(!Number.isInteger(old)||old<6||old>=9)return;
    label='新财报入选评分从 '+old+' 分提高到 '+(old+1)+' 分';
    strategy={...s,nativeParameters:{...s.nativeParameters,minimumScore:old+1}};
  }else if(m&&!m.metrics.w17_gate){
    const names=m.buy.flatMap(c=>[c.left,...(typeof c.right==='string'?[c.right]:[])]);
    for(const name of names){
      const metric=m.metrics[name];
      if(!metric||!('sessions' in metric)||metric.sessions<3)continue;
      const n=metric.sessions-Math.max(1,Math.round(metric.sessions/10));
      label='入场指标 '+name+' 的窗口从 '+metric.sessions+' 改为 '+n+' 个交易日';
      strategy={...s,mechanical:{...m,metrics:{...m.metrics,[name]:{...metric,sessions:n}}}};
      break;
    }
  }
  if(!label)return;
  const note='\n\n本次试验生效的选股条件（替代原条件）　'+label+'。';
  const assessment=s.assessment?{...s.assessment,entry:s.assessment.entry+note}:undefined;
  const result=fundPackageSchema.safeParse({...pkg,guide:pkg.guide+note,
    strategy:{...strategy,assessment,rules:s.rules+note}});
  if(result.success)return {label,value:{requestId:randomUUID(),package:result.data}};
}
