import {mechanicalStrategy} from '@chives/server/mechanical';

const labels={prior_high:'前期最高价窗口',prior_low:'前期最低价窗口',sma:'收盘均线窗口',volume_ratio:'成交量比值窗口',return:'收益率窗口'};
export function MechanicalFields({template,text,change,disabled}:{
  template?:Record<string,unknown>|undefined;text:string;change:(value:string)=>void;disabled:boolean;
}){
  if(!template?.mechanical)return null;
  const initial=mechanicalStrategy.safeParse(template.mechanical);
  let data:Record<string,unknown>;
  try{data=JSON.parse(text);}catch{return <p role="status">请补全下方 JSON 后再调整交易规则。</p>;}
  const parsed=mechanicalStrategy.safeParse(data?.mechanical);
  if(!initial.success||!parsed.success)return <p role="status">请检查下方 JSON 中的机械规则。</p>;
  const rule=parsed.data;
  const original=initial.data;
  function update(){
    if(rule.version===original.version||rule.version==='v'+(BigInt(original.version.slice(1))+1n)){
      const unchanged=JSON.stringify({...rule,version:original.version})===JSON.stringify(original);
      rule.version=unchanged?original.version:'v'+(BigInt(original.version.slice(1))+1n);
    }
    change(JSON.stringify({...data,mechanical:rule},null,2));
  }
  function field(key:string,label:string,value:number,prior:number|undefined,max:number,apply:(n:number)=>void){
    return <label key={key}>{label}
      <small>{prior===undefined?'新增':'当前 '+prior+' 日'} · 1 至 {max} 个交易日</small>
      <input type="number" aria-label={label} required min={1} max={max} step={1} defaultValue={value}
        onChange={e=>{
          if(!e.currentTarget.validity.valid)return;
          apply(e.currentTarget.valueAsNumber);
          update();
        }}/>
    </label>;
  }
  return <fieldset className="bot-info__native" disabled={disabled}>
    <legend>调整机械规则</legend>
    {Object.entries(rule.metrics).map(([key,m])=>{
      if(m.kind==='close')return null;
      const before=original.metrics[key];
      return field(key,labels[m.kind]+'（'+key+'）',m.sessions,before&&'sessions' in before?before.sessions:undefined,
        252-(m.lag??0),n=>{m.sessions=n;});
    })}
    {rule.maxHoldingSessions!==undefined&&field('holding-limit','最长持仓',rule.maxHoldingSessions,original.maxHoldingSessions,252,n=>{rule.maxHoldingSessions=n;})}
    <label>候选排序（{rule.rank.metric}）
      <select aria-label="候选排序" value={rule.rank.order} onChange={e=>{
        rule.rank.order=e.target.value==='ascending'?'ascending':'descending';
        update();
      }}><option value="descending">从高到低</option><option value="ascending">从低到高</option></select>
    </label>
    <small>每个窗口单独设置。修改后请核对下方规则，提案通过回放和审批后才会生效。</small>
  </fieldset>;
}

export function MechanicalChanges({before,after}:{before:unknown;after:unknown}){
  const a=mechanicalStrategy.safeParse(before),b=mechanicalStrategy.safeParse(after);
  if(!a.success||!b.success)return null;
  const current=a.data,next=b.data;
  const rows:string[]=[];
  for(const [key,m] of Object.entries(next.metrics)){
    const old=current.metrics[key];
    if(old&&old.kind===m.kind&&'sessions' in old&&'sessions' in m&&old.sessions!==m.sessions)
      rows.push(labels[m.kind]+'（'+key+'）　'+old.sessions+' 日 → '+m.sessions+' 日');
  }
  const duration=(n?:number)=>n===undefined?'未指定':n+' 日';
  if(current.maxHoldingSessions!==next.maxHoldingSessions)
    rows.push('最长持仓　'+duration(current.maxHoldingSessions)+' → '+duration(next.maxHoldingSessions));
  const rank=(r:typeof next.rank)=>r.metric+(r.order==='ascending'?' 从低到高':' 从高到低');
  if(rank(current.rank)!==rank(next.rank))rows.push('候选排序　'+rank(current.rank)+' → '+rank(next.rank));
  if(!rows.length)return null;
  return <><dt>窗口、持仓与排序变更</dt><dd>{rows.map(row=><p key={row}>{row}</p>)}
    <small>条件、指标定义及案例请核对下方完整规则。</small></dd></>;
}
