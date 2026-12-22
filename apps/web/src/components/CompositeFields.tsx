import {useState} from 'react';
import {compositeSchema,parameterSchema} from '@chives/server/combined';
import definitions from '../../../../config/fund-native-parameters.json';

export const combined=compositeSchema(parameterSchema.parse(definitions));

export function CompositeFields({template,text,change,disabled}:{
  template?:Record<string,unknown>|undefined;text:string;change:(value:string)=>void;disabled:boolean;
}){
  // The parent remounts on manual JSON edits. Keep intermediate totals editable.
  const [draft,setDraft]=useState(()=>{
    try{return combined.safeParse(JSON.parse(text).composite).data;}catch{return undefined;}
  });
  if(!template?.composite)return null;
  const original=combined.safeParse(template.composite).data;
  if(!original||!draft)return <p role="status">请检查下方 JSON 中的组合规则及权重合计。</p>;
  const rule=structuredClone(draft);
  const total=rule.components.reduce((sum,c)=>sum+c.weight,0);
  const update=()=>{
    const next='v'+(BigInt(original.version.slice(1))+1n);
    if(rule.version===original.version||rule.version===next)
      rule.version=JSON.stringify({...rule,version:original.version})===JSON.stringify(original)?original.version:next;
    setDraft(rule);
    change(JSON.stringify({...JSON.parse(text),composite:rule},null,2));
  };
  const number=(label:string,value:number,max:number,set:(n:number)=>void)=>
    <label>{label}<input aria-label={label} type="number" required min={1} max={max} step={1} defaultValue={value}
      onChange={e=>{if(e.currentTarget.validity.valid){set(e.currentTarget.valueAsNumber);update();}}}/></label>;
  return <fieldset className="bot-info__native" disabled={disabled}>
    <legend>组合策略</legend>
    <p role="status">权重合计 {total} / 100{total!==100?'，请调至 100 后再提交。':''}</p>
    {rule.components.map(c=><div key={c.id}>
      {number(c.label+'权重',c.weight,100,n=>c.weight=n)}
      <label><input style={{width:'auto'}} type="checkbox" checked={rule.veto.includes(c.id)}
        onChange={e=>{rule.veto=e.target.checked?[...rule.veto,c.id]:rule.veto.filter(x=>x!==c.id);update();}}/>
        {c.label}可单独触发退出</label>
    </div>)}
    {(['buy','sell'] as const).map(side=>{
      const vote=rule[side],title=side==='buy'?'买入':'卖出';
      return <div key={side}>
        {vote.mode==='weighted'&&number(title+'最低分',vote.points,100,n=>vote.points=n)}
        {vote.mode==='confirmation'&&<label>{title}主规则<select value={vote.primary}
          onChange={e=>{vote.primary=e.target.value;update();}}>
          {rule.components.map(c=><option value={c.id} key={c.id}>{c.label}</option>)}</select></label>}
        {'matches' in vote?number(title+'最少票数',vote.matches,rule.components.length,n=>vote.matches=n):
          <p>{title}需{vote.mode==='all'?'全部规则':'任一规则'}同意</p>}
      </div>;
    })}
    {rule.maxHoldingSessions!==undefined&&number('最长持仓（交易日）',rule.maxHoldingSessions,252,n=>rule.maxHoldingSessions=n)}
  </fieldset>;
}
