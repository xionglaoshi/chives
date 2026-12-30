import {mechanicalStrategy} from '@chives/server/mechanical';

import {nativeCadence,compositeSchema,parameterSchema,validateParameters} from '@chives/server/combined';
import rawDefinitions from '../../../../config/fund-native-parameters.json';

const definitions=parameterSchema.parse(rawDefinitions);
const combined=compositeSchema(definitions);
type Strategy={mechanical?:unknown;cadence?:unknown;composite?:unknown;nativeParameters?:unknown;executor?:unknown};
function periodLabel(value:unknown){
  return value==='daily'?'每日':value==='weekly'?'每周最后一个交易日':value==='monthly'?'每月最后一个交易日':value==='financial'?'财务事件':null;
}
function Parameters({executor,values}:{executor:string;values:Record<string,number>}){
  const fields=definitions[executor]!;
  return <>{Object.entries(fields).map(([key,field])=><p key={key}>{field.label}&#x3000;{values[key]}</p>)}</>;
}
export function MarketRules({strategy:s}:{strategy:Strategy}){
  const period=periodLabel(s.cadence);
  const invalid=<p role="status">无法核对该版本的规则，请查看完整策略文件。</p>;
  if([s.composite,s.mechanical,s.nativeParameters].filter(x=>x!==undefined).length>1)return invalid;
  if(s.nativeParameters!==undefined){
    if(!period||typeof s.executor!=='string'||nativeCadence(s.executor)!==s.cadence||!s.nativeParameters||typeof s.nativeParameters!=='object'||Array.isArray(s.nativeParameters)
       ||!Object.values(s.nativeParameters).every(Number.isFinite))return invalid;
    const values=s.nativeParameters as Record<string,number>;
    let ok=true;
    validateParameters(definitions,s.executor,values,()=>{ok=false;});
    return ok?<section className="pm-rule"><h3>所选版本的原生参数 · {s.executor}</h3><p>运行周期&#x3000;{period}</p>
      <Parameters executor={s.executor} values={values}/></section>:invalid;
  }
  if(s.executor!==undefined&&(s.composite!==undefined||s.mechanical!==undefined))return invalid;
  if(s.composite===undefined)return <Mechanical strategy={s}/>;
  const result=combined.safeParse(s.composite);
  if(!result.success||!period||s.cadence==='financial')return invalid;
  const rule=result.data;
  const name=(id:string)=>rule.components.find(c=>c.id===id)!.label+'（'+id+'）';
  function vote(v:typeof rule.buy){
    switch(v.mode){
      case 'all':return '全部子规则满足';
      case 'any':return '任一子规则满足';
      case 'weighted':return '至少 '+v.matches+' 项满足，且合计至少 '+v.points+' 分';
      case 'confirmation':return name(v.primary)+' 必须满足，含主规则共至少 '+v.matches+' 项满足';
    }
  }
  return <section className="pm-rule"><h3>所选版本的组合规则 · {rule.version}</h3>
    <p>买入候选&#x3000;{period}核对，{vote(rule.buy)}</p>
    <p>退出&#x3000;{vote(rule.sell)}</p>
    {!!rule.veto.length&&<p>可单独触发退出&#x3000;{rule.veto.map(name).join('、')}</p>}
    {rule.maxHoldingSessions&&<p>最长持仓&#x3000;{rule.maxHoldingSessions} 个交易日</p>}
    <small>买入还要求子规则证据完整、没有退出信号。按入场得分排序。</small>
    {rule.components.map(c=><details key={c.id}><summary>{name(c.id)} · {c.weight} 分</summary>
      {'source' in c?<><p>{c.source.executor} · {periodLabel(c.cadence)}</p>
        <Parameters executor={c.source.executor} values={c.source.parameters}/></>:<>
        {c.validSessions&&<p>入场信号有效期&#x3000;{c.validSessions} 个交易日</p>}
        <Mechanical strategy={{mechanical:c.rule,cadence:c.cadence}} nested/>
      </>}
    </details>)}
  </section>;
}

function Mechanical({strategy,nested=false}:{strategy:Strategy;nested?:boolean}){
  if(strategy.mechanical===undefined)return null;
  const parsed=mechanicalStrategy.safeParse(strategy.mechanical);
  const cadence=strategy.cadence;
  const period=cadence==='daily'?'每日':cadence==='weekly'?'每周最后一个交易日':cadence==='monthly'?'每月最后一个交易日':null;
  if(!parsed.success||!period)return <p role="status">无法核对该版本的机械规则，请查看完整策略文件。</p>;
  const rule=parsed.data;
  function label(name:string|number){
    if(typeof name==='number')return String(name);
    const metric=rule.metrics[name]!;
    const span='sessions' in metric?metric.sessions:0;
    const text={close:'收盘价',sma:span+' 日收盘均线',prior_high:'此前 '+span+' 日最高价',
      prior_low:'此前 '+span+' 日最低价',volume_ratio:'成交量与此前 '+span+' 日均量之比',return:span+' 日收益率'}[metric.kind];
    return metric.lag?text+'（回看 '+metric.lag+' 日前的值）':text;
  }
  return <section className="pm-rule">
    <h3>{nested?'子规则':'所选版本的机械规则'} · {rule.version}</h3>
    {(['observe','buy','sell'] as const).map(group=><p key={group}>
      <strong>{{observe:'观察',buy:'买入候选',sell:'退出'}[group]}</strong>{'　'}
      {rule[group].map(c=>label(c.left)+' '+({gt:'>',gte:'≥',lt:'<',lte:'≤',eq:'='}[c.op])+' '+label(c.right)+
        (c.multiplier!==undefined&&c.multiplier!==1?' × '+c.multiplier:'')).join('，且')}
    </p>)}
    {nested?<p>核对周期&#x3000;{period}</p>:<p><strong>候选排序</strong>&#x3000;{period}按{label(rule.rank.metric)}{rule.rank.order==='ascending'?'从低到高':'从高到低'}排序</p>}
    {!nested&&rule.maxHoldingSessions&&<p><strong>最长持仓</strong>&#x3000;{rule.maxHoldingSessions} 个交易日</p>}
    {!nested&&<small>按本版规则文件生成。作者说明可能保留旧参数。股票池、数据覆盖和模拟成交条件另行校验。</small>}
  </section>;
}
