import {describePolicy,executionPolicy,policyNames} from '@chives/server/combined';
import './execution-fields.css';

export function ExecutionSummary({value}:{value:unknown}){
  const parsed=executionPolicy.safeParse(value);
  if(!parsed.success)return null;
  return <section className="trade-summary" aria-label="强制交易限制"><strong>强制交易限制</strong>
    <p>{describePolicy(parsed.data).join(' · ')}</p>
    <small>仓位按账户净值计算。涨价导致超限时暂停新增买入，不主动减仓。止损、止盈按收盘判断，下一交易日开盘尝试卖出。</small>
  </section>;
}
export type Values=Record<string,unknown>;
const required=['maxSinglePct','maxTotalPct','maxPositions'] as const;
export function ExecutionFields({value,change,optional=false,disabled=false}:{
  value:Values;change:(v:Values)=>void;optional?:boolean;disabled?:boolean;
}){
  const fields=(keys:readonly (keyof typeof policyNames)[],mandatory:boolean)=><div className="trade-fields__grid">
    {keys.map(key=>{
      const count=['maxPositions','maxDailyBuys','cooldownSessions','lossCooldownSessions','maxHoldingSessions','maxRank'].includes(key);
      const signed=key==='maxOpenGapPct'||key==='maxChangePct';
      return <label key={key}>{policyNames[key]}
        <input aria-label={policyNames[key]} type="number" step={count?1:0.01} min={count?1:signed?-100:key==='minVolumeRatio'?0:0.01}
          max={count?10000:key.endsWith('Pct')&&key!=='takeProfitPct'?100:undefined}
          required={mandatory} value={typeof value[key]==='number'?String(value[key]):''}
          onChange={event=>{
            const n=event.currentTarget.valueAsNumber;
            const next={...value};
            if(Number.isFinite(n))next[key]=n;else delete next[key];
            change(next);
          }}/>
      </label>;
    })}
  </div>;
  return <fieldset className="trade-fields" disabled={disabled}>
    <legend>强制交易限制</legend>
    <small>{optional?'旧版可保留原规则。补设时请填全三项。':'请明确三项上限。'}以净值为基准，10% 请填 10。</small>
    {fields(required,!optional||Object.keys(value).length>0)}
    {optional&&<details><summary>更多交易条件</summary>
      <small>固定分配留空时由模型选择。填写后按策略排序逐只分配净值比例，仍受仓位、现金及成交限制。</small>
      {fields(['fixedAllocationPct','maxDailyBuys','maxDailyBuyPct','maxSectorPct','cooldownSessions','lossCooldownSessions',
        'maxHoldingSessions','stopLossPct','takeProfitPct','trailingStopPct','minPrice','maxPrice',
        'maxOpenGapPct','maxRank','minVolumeRatio','maxChangePct'],false)}
      <small>价格、量比或行业资料不足时，对应的买入限制会拦截订单。星期、板块、行业和股票清单可在下方 JSON 中填写。</small>
    </details>}
  </fieldset>;
}

export function RevisionLimits({text,change,disabled}:{text:string;change:(v:string)=>void;disabled:boolean}){
  let rules;
  try{rules=JSON.parse(text);}catch{return null;}
  if(!rules||typeof rules!=='object'||Array.isArray(rules))return null;
  return <ExecutionFields value={rules.execution??{}} disabled={disabled} optional change={next=>{
    change(JSON.stringify({...rules,execution:Object.keys(next).length?next:undefined},null,2));
  }}/>;
}
