import {useCallback,useEffect,useState} from 'react';
import {desk} from './deskApi';
import './UsageBill.css';
type Scope='day'|'week'|'month';
type Amount={tokens:number;coins:number;calls:number;unknown:number;pending:number};
type Bucket=Amount&{models:Record<string,Amount>};
type View=Amount&{bots:Record<string,Amount>;buckets:Record<string,Bucket>};
type Period={all:View;models:Record<string,View>};
type Bill={botNames?:Record<string,string>;schemaVersion:number;rate:number;updatedAt:string;models:string[];bots:string[];issues:number;firstDay:string|null;periods:Record<Scope,Record<string,Period>>};
const names:Record<string,string>={ceo:'总顾问',cef:'首席经济学家',cio:'总顾问',cro:'风控总监',mmo:'总顾问',analyst:'总顾问',hqr:'量化总监',unassigned:'其他'};
const num=(n:number)=>n.toLocaleString('zh-CN'),coins=(n:number)=>n>0&&n<.01?'不足 0.01':n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const empty:View={tokens:0,coins:0,calls:0,unknown:0,pending:0,bots:{},buckets:{}};
const iso=(t:Date)=>t.toISOString().slice(0,10);
const today=()=>iso(new Date(Date.now()+8*3600000));
function offset(date:string,days:number,months=0){const t=new Date(date+'T00:00:00Z');t.setUTCMonth(t.getUTCMonth()+months);t.setUTCDate(t.getUTCDate()+days);return iso(t);}
function start(s:Scope,d:string){return s==='day'?d:s==='month'?d.slice(0,7)+'-01':offset(d,-((new Date(d+'T00:00:00Z').getUTCDay()+6)%7));}
function shift(s:Scope,d:string,n:number){return s==='month'?offset(d,0,n):offset(d,n*(s==='day'?1:7));}
const palette=['#566eb2','#c48537','#428b7b','#9568ad','#bd6176','#547e98','#8c7946','#738e4b'];
function colors(models:string[]){const used=new Set<number>();return Object.fromEntries(models.map(m=>{let i=[...m].reduce((h,c)=>(h*31+c.charCodeAt(0))>>>0,7)%palette.length;
  while(used.size<palette.length&&used.has(i))i=(i+1)%palette.length;used.add(i);return [m,palette[i]];}));}
export function UsageBill(){
 const [doc,setDoc]=useState<Bill|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 const [scope,setScope]=useState<Scope>('week'),[anchor,setAnchor]=useState<string|null>(null),[model,setModel]=useState(''),[unit,setUnit]=useState<'tokens'|'coins'>('tokens'),[point,setPoint]=useState('');
 const reload=useCallback(()=>setRetry(v=>v+1),[]);
 useEffect(()=>{let active=true,busy=false;async function load(){if(!active||busy||document.hidden)return;busy=true;
    try{const d=await desk<Bill>('billing');if(d.schemaVersion!==1||!d.periods?.week)throw Error();if(active){setDoc(d);setError('');}}
    catch{if(active)setError('暂时无法更新用量账单。');}finally{busy=false;}}
   void load();const timer=setInterval(()=>void load(),10_000);document.addEventListener('visibilitychange',load);window.addEventListener('focus',load);
   return()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',load);window.removeEventListener('focus',load);};},[retry]);
 if(!doc)return <div className="bill-status" role="status">{error||'正在核对本地用量回执…'} {error&&<button onClick={reload}>重试</button>}</div>;
 const current=today(),key=start(scope,anchor??current),period=doc.periods[scope][key],v=(model?period?.models[model]:period?.all)??empty;
 const count=scope==='day'?24:scope==='week'?7:new Date(shift('month',key,1)+'T00:00:00Z').getTime()/86400000-new Date(key+'T00:00:00Z').getTime()/86400000;
 const ms=model?[model]:doc.models,c=colors(doc.models),label=scope==='day'?key:scope==='month'?key.slice(0,7):key+' 至 '+offset(key,6).slice(5);
 const keys=Array.from({length:count},(_,i)=>scope==='day'?String(i).padStart(2,'0'):offset(key,i));
 const short=(k:string)=>scope==='day'?k+'时':k.slice(5).replace('-','/');
 const vals=keys.map(k=>v.buckets[k]?.[unit]??0),highest=Math.max(...vals,unit==='tokens'?1:.01);
 const step=10**Math.floor(Math.log10(highest)),max=Math.ceil(highest/step)*step;
 const display=(a:Amount,u:'tokens'|'coins')=>a.calls>0&&a.calls===a.unknown+a.pending?'—':u==='tokens'?num(a.tokens):coins(a.coins);
 const tick=(n:number)=>unit==='tokens'?Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:1}).format(n):Number(n.toFixed(3)).toLocaleString('zh-CN');
 const change=(s:Scope)=>{setScope(s);setPoint('');};const move=(n:number)=>{setAnchor(shift(scope,key,n));setPoint('');};
 const pointText=(k:string)=>short(k)+'　'+(ms.filter(m=>v.buckets[k]?.models[m]?.calls).map(m=>m+' '+display(v.buckets[k]!.models[m]!,unit)).join('　')||'暂无已记录的用量');
 const botIds=[...new Set([...doc.bots,...Object.keys(v.bots)].map(id=>id==='trader'?'mmo':id))];
 const rows={...v.bots};
 if(rows.trader){
   const current=rows.mmo??empty, legacy=rows.trader;
   const tokens=current.tokens+legacy.tokens;
   rows.mmo={tokens,coins:tokens/doc.rate,calls:current.calls+legacy.calls,
     unknown:current.unknown+legacy.unknown,pending:current.pending+legacy.pending};
 }
 return <div className="usage-bill">
 {error&&<p role="alert">{error}以下保留上次读取的数字。 <button onClick={reload}>重试</button></p>}
 {doc.issues>0&&<p role="status">部分回执暂未读完，以下为已取得的用量。系统会自动重试。</p>}
 <div className="bill-tools"><select aria-label="时间尺度" value={scope} onChange={e=>change(e.currentTarget.value as typeof scope)}>
 <option value="day">日</option><option value="week">周</option><option value="month">月</option></select>
 <div className="bill-period"><button aria-label="上一期" disabled={!doc.firstDay||key<=start(scope,doc.firstDay)} onClick={()=>move(-1)}>‹</button><strong>{label}</strong><button aria-label="下一期" disabled={key>=start(scope,current)} onClick={()=>move(1)}>›</button></div>
 <select aria-label="筛选模型" value={model} onChange={e=>{setModel(e.target.value);setPoint('');}}><option value="">全部模型</option>{doc.models.map(m=><option key={m}>{m}</option>)}</select></div>
 <div className="bill-stats">{[['总 Tokens',display(v,'tokens')],['消耗韭菜币',display(v,'coins')],['模型调用',num(v.calls)]].map(([k,n])=><div key={k}><span>{k}</span><strong>{n}</strong></div>)}</div>
 {!!(v.unknown||v.pending)&&<p className="bill-note">其中 {v.unknown} 次未回报用量，{v.pending} 次尚待回执。以上 Tokens 和韭菜币仅合计已计量部分。</p>}
 {!v.calls&&<p className="bill-note">所选范围暂无已记录的模型调用。</p>}
 <section className="bill-chart"><div className="bill-heading"><h3>模型用量趋势</h3><select aria-label="用量单位" value={unit} onChange={e=>setUnit(e.currentTarget.value==='coins'?'coins':'tokens')}>
 <option value="tokens">Tokens</option><option value="coins">韭菜币</option></select></div>
 <div className="bill-legend">{ms.map(m=><span key={m}><i style={{background:c[m]}}/>{m}</span>)}</div>
 <div className="bill-plot"><div className="bill-scale">{[max,max/2,0].map(n=><span key={n}>{tick(n)}</span>)}</div><div className="bill-bars">{keys.map((k,i)=>{
 const future=scope==='day'?(key===current&&Number(k)>new Date(Date.now()+8*3600000).getUTCHours()):k>current;
 return <button key={k} disabled={future} aria-label={short(k)+(future?' 尚未到达':' '+display(v.buckets[k]??empty,unit)+(unit==='tokens'?' Tokens':' 韭菜币'))} title={pointText(k)} aria-pressed={point===k} onClick={()=>setPoint(point===k?'':k)}>
 {ms.map(m=><i key={m} style={{background:c[m],height:100*(v.buckets[k]?.models[m]?.[unit]??0)/max+'%'}}/>)}{(count<=7||[0,Math.floor(count/2),count-1].includes(i))&&<small>{scope==='week'?['一','二','三','四','五','六','日'][i]:scope==='month'?k.slice(-2):k}</small>}</button>;})}</div></div>
 <p className="bill-note" aria-live="polite">{point?pointText(point)+' · '+(unit==='tokens'?'Tokens':'韭菜币'):'点选柱子可查看该时段各模型用量。'}</p></section>
 <section className="bill-roles"><div className="bill-heading"><h3>各 Bot 用量</h3><small>{label} · {model||'全部模型'}</small></div>
 <table><thead><tr><th>Bot</th><th>Tokens</th><th>韭菜币</th></tr></thead><tbody>{botIds.map(b=>{const r=rows[b]??empty;return <tr key={b}><th scope="row">{doc.botNames?.[b]??names[b]??'其他'}</th><td>{display(r,'tokens')}</td><td>{display(r,'coins')}</td></tr>;})}</tbody></table></section>
 <details className="bill-method"><summary>数据来源与更新时间</summary><p>账单最近变更于北京时间 {new Date(doc.updatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}。Chives 运行层在本机统计模型回执，每 {num(doc.rate)} Tokens 折算 1 韭菜币。后台每 30 秒核对，页面打开时每 10 秒读取一次。</p>
 <p>历史仅含可核验回执{doc.firstDay?'，最早记录为 '+doc.firstDay:''}。缺失的历史用量不按回复长度估算。“其他”包含没有对应岗位的系统调用。</p></details>
 </div>;
}
