import {useEffect,useState} from 'react';
import {securityLabel,type Security} from './securityLabel';
import {useSecuritySearch} from './useSecuritySearch';
import {desk} from './deskApi';

type Position=Security & {qty:number;cost_price:number};
type Quote={price:number;basis:string;as_of:string};
const currency=new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'});
const amount=(n:number|null)=>n===null?'—':currency.format(n);

export function HoldingSecurityFields({current,hidden}:{current:Position|null;hidden:boolean}){
 const [text,setText]=useState(current?securityLabel(current):'');
 const [choice,setChoice]=useState<Security|null>(null);
 const [cost,setCost]=useState(current?String(current.cost_price):''),[qty,setQty]=useState(current?String(current.qty):'100');
 const [result,setResult]=useState<{code:string;quote:Quote|null}|null>(null);
 const {matches,exact,loading,failed}=useSecuritySearch(!current&&!choice,text);
 const selected=current??choice??exact;
 const code=selected?.code??'';
 useEffect(()=>{
  if(!code)return;
  let active=true;
  function load(){desk<Quote|null>('holdings','POST',{action:'quote',code}).then(quote=>{if(active)setResult({code,quote});}).catch(()=>{if(active)setResult({code,quote:null});});}
  load();const timer=window.setInterval(load,60000);
  return ()=>{active=false;window.clearInterval(timer);};
 },[code]);
 const quote=result?.code===code?result.quote:null;
 const count=Number(qty),validQty=Number.isSafeInteger(count)&&count>0;
 const value=quote&&validQty?quote.price*count:null;
 const basis=validQty&&Number(cost)>0?Number(cost)*count:null;
 const profit=value!==null&&basis!==null?value-basis:null;
 return <>
 <div className="holding-form-row"><div>
 <label>证券代码、拼音首字母或名称
  <input required readOnly={!!current} value={text} placeholder="例如 002183、YYT 或 怡亚通"
   onChange={e=>{setChoice(null);setText(e.target.value);}}/>
 </label>
 <input type="hidden" name="code" value={code}/><input type="hidden" name="name" value={selected?.name??''}/>
 {!current&&!choice&&matches.length>0&&<div className="holding-security-matches" aria-label="匹配证券">
  {matches.map(stock=><button type="button" key={stock.code} onClick={()=>{setChoice(stock);setText(securityLabel(stock));}}>{securityLabel(stock)}</button>)}
 </div>}
 {!current&&!choice&&text.trim()&&!matches.length&&<small role="status">
  {loading?'正在加载证券名录…':failed?'本地名录加载失败，请重新打开添加。':'未找到该证券，请核对代码或名称。'}</small>}
 </div>
 <div><span>当前价格（元）</span><output>{quote?quote.price:code?(result?.code===code?'暂无行情':'读取中…'):'—'}</output>{quote&&<small>{quote.basis} · {quote.as_of}</small>}</div></div>
 <div className="holding-form-row"><label>成本价（元）<input name="cost" type="number" required min="0.000001" step="any" value={cost} onChange={e=>setCost(e.target.value)}/></label>
 <label>{/^(11|12|81)/.test(code)&&!code.endsWith('.OF')?'持有数量（张）':code.endsWith('.OF')||/^(5|15|16|18)/.test(code)?'持有份数（份）':'持股数（股）'}<input name="qty" type="number" required min="1" step="1" value={qty} onChange={e=>setQty(e.target.value)}/></label></div>
 <div className="holding-valuation" aria-live="polite">{[['持股市值',value],['持股总成本',basis],['账面盈亏',profit]].map(([label,n])=><div key={label}><span>{label}</span><output className={label==='账面盈亏'&&!hidden&&profit?(profit>0?'holding-gain':'holding-loss'):''}>{hidden?'••••':amount(n as number|null)}</output></div>)}</div>
 </>;
}
