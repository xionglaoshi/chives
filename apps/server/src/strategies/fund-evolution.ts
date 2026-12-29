import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import type {FundPackage} from '../bots/fund-package.js';
import {fundRuleTemplate} from './catalog.js';
import {nativeParameterDefinitions} from './fund-native-parameters.js';
import {fundOptimizationChanges} from './fund-optimization.js';

// Use the actual executable package. No generated code or changes to the manager's identity.
export function hypothesis(pkg:FundPackage,round:number){
  const template=fundRuleTemplate(pkg.strategy);
  const choices:{reason:string;changes:ReturnType<typeof fundOptimizationChanges>}[]=[];
  const add=(reason:string,edits:Parameters<typeof fundOptimizationChanges>[1])=>{
    try{choices.push({reason,changes:fundOptimizationChanges(pkg,edits)});}catch{/* invalid constraint combination */}
  };
  const step=1+(round-1)%5;
  const rule=template.composite??template.mechanical;
  if(rule){
    const next='v'+(Number(rule.version.slice(1))+1);
    if(template.mechanical){
      const m=template.mechanical;
      add('检验候选股反向排序能否提高扣费后收益',{mechanical:{...m,version:next,
        rank:{...m.rank,order:m.rank.order==='ascending'?'descending':'ascending'}}});
      for(const group of ['buy','sell'] as const){
        const index=m[group].findIndex(c=>c.op!=='eq'&&typeof c.right==='number');
        if(index<0)continue;
        const cond=structuredClone(m[group]),item=cond[index]!;
        const old=Number(item.right),delta=Math.max(.001,Math.abs(old)*.03)*step;
        item.right=Number((old+(item.op.startsWith('g')?delta:-delta)).toFixed(6));
        add('检验'+(group==='buy'?'买入':'卖出')+'条件 '+item.left+' 从 '+old+' 调至 '+item.right,{mechanical:{...m,version:next,[group]:cond}});
      }
    }
    if(template.composite){
      const c=template.composite;
      for(const field of ['buy','sell'] as const){
        const vote=c[field];
        if(vote.mode==='all'&&field==='buy')continue;
        const change=vote.mode==='weighted'?{...vote,points:vote.points+step}:
          vote.mode==='confirmation'?{...vote,matches:vote.matches+1}:
          {mode:vote.mode==='any'?'all':'any'} as const;
        add('检验组合'+(field==='buy'?'买入':'卖出')+'投票 '+JSON.stringify(change),{composite:{...c,version:next,[field]:change}});
      }
    }
    for(const sign of [-1,1]){
      const n=Math.min(252,Math.max(1,(rule.maxHoldingSessions??20)+sign*step*3));
      if(n===rule.maxHoldingSessions)continue;
      const reason='检验持仓上限 '+n+' 个交易日的净收益';
      add(reason,template.composite?{composite:{...template.composite,version:next,maxHoldingSessions:n}}:
        {mechanical:{...template.mechanical!,version:next,maxHoldingSessions:n}});
    }
  }else if(template.nativeParameters&&template.executor){
    for(const [key,def] of Object.entries(nativeParameterDefinitions[template.executor]??{})){
      const old=template.nativeParameters[key]!;
      const sign=/^(maximum|entryPercentile|watchPercentile|bandwidthQuantile)/.test(key)?-1:1;
      const delta=def.integer?step:Math.max(.0001,Math.min(Math.abs(old)*.05||.002,(def.max-def.min)/50))*step;
      const value=Number(Math.max(def.min,Math.min(def.max,old+sign*delta)).toFixed(6));
      if(value!==old)add('检验'+def.label+'从 '+old+' 调至 '+value+' 后的净收益',{nativeParameters:{[key]:value}});
    }
  }
  return choices[(round-1)%choices.length];
}

export function rulesOnly(a:FundPackage,b:FundPackage){
  const strip=(p:FundPackage)=>{
    const {executor,nativeParameters,mechanical,composite,turnaround,...rest}=p.strategy;
    return {...p,strategy:rest};
  };
  return isDeepStrictEqual(strip(a),strip(b))&&!isDeepStrictEqual(a.strategy,b.strategy);
}

const run=z.object({checks:z.array(z.object({date:z.string()})).optional(),curve:z.array(z.object({date:z.string(),equity:z.number().positive()})),
  metrics:z.object({completedSales:z.number().int().nonnegative()})});
export function evolutionVerdict(comparison:unknown){
  const parsed=z.object({baseline:run,proposal:run}).safeParse(comparison);
  if(!parsed.success)return {issue:'缺少可核算的净值或卖出数据'};
  const {baseline:a,proposal:b}=parsed.data;
  const n=a.curve.length;
  if(n<40||b.curve.length!==n||a.curve.some((r,i)=>r.date!==b.curve[i]?.date))
    return {issue:'需要至少 40 个同源交易日'};
  if([a,b].some(r=>r.checks&&(r.checks.length!==n||r.checks.some((c,i)=>c.date!==r.curve[i]?.date))))
    return {issue:'净值日期与回放检查记录不一致'};
  const calc=(v:z.infer<typeof run>)=>{
    const start=v.curve[0]!.equity,mid=v.curve[Math.floor(n/2)]!.equity,end=v.curve.at(-1)!.equity;
    let peak=start,drawdown=0;
    for(const {equity} of v.curve){
      peak=Math.max(peak,equity);
      drawdown=Math.max(drawdown,1-equity/peak);
    }
    const total=end/start-1;
    return {early:mid/start-1,late:end/mid-1,total,drawdown,score:total-drawdown,sales:v.metrics.completedSales};
  };
  const before=calc(a),after=calc(b);
  const issue=after.sales<5?'候选卖出不足 5 笔':
    after.early<=0||after.late<=0?'候选前后两段未持续盈利':
    after.total<=before.total||after.late<=before.late?'全期或后半段扣费后收益未改善':
    after.score<=before.score?'扣费后收益减最大回撤未改善':null;
  return {before,after,issue};
}
