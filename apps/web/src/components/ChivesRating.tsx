import {useEffect,useState} from 'react';
import {appPath} from '../appPath';
import './ChivesRating.css';

const axes=[
 ['C','走势稳健度','Consistency','结合净值波动、大幅跳动和盈利月份。市场波动越高，对同步波动的扣分越少。'],
 ['H','业绩厚度','History','按有效结算日占近三年交易日的比例线性计分，三年满分。空仓也计入，缺报不计。'],
 ['I','超额收益力','Index Edge','与同期中证全指全收益 复合年化持平得 3 分。每领先 5 个百分点加 0.1 分，每落后 1 个百分点减 0.1 分。'],
 ['V','短线爆发力','Velocity','每月取最佳 5 日、20 日涨幅，分别计算第 90 百分位。两项权重 60%、40%，满分线分别为 10%、20%。'],
 ['E','逆风防守力','Endurance','只看中证全指全收益 下跌日。平均跌幅与指数相同得 2.5 分，不跌得 5 分，达到两倍跌幅得 0 分。'],
 ['S','社区影响力','Social Reach','独立关注和克隆用户按对数增长，分别占 2 分和 3 分。排除作者、重复操作，每月按市场第 99 百分位更新基准。']
] as const;
type Axis=typeof axes[number][0];
type Rating={
 version:string;ledger:number;generated:string;source:string;benchmark:string;
 scores:Record<Axis,number|null>;
 stats:{first:string|null;last:string|null;days:number;target:number;months:number;matched:number;
 replayThrough?:string;replayDays?:number;unsettledDay?:string;
 positive?:number;sigma?:number;vol?:number;jump?:number;annual?:number;indexAnnual?:number;edge?:number;base?:string;
 p5?:number;p20?:number;downDays:number;weightDays?:number;downWeight?:number;botDown?:number;indexDown?:number;follows:number;clones:number;limits:number[]}
};
type ResponseData={rating:Rating|null;pending:boolean};
const number=(n?:number)=>n==null?'—':n.toFixed(2);
const pct=(n?:number)=>n==null?'—':number(n)+'%';
const display=(v:number|null)=>v==null?'待评':v.toFixed(1);
function evidence({stats:s,scores}:Rating,k:Axis){
 switch(k){
 case 'C':return scores.C==null?(s.months?'缺少完整的同期指数数据':'需积累一个完整自然月的日收益'):
  '正收益月份 '+s.positive+' / '+s.months+'，日波动 '+pct(s.sigma)+'，指数波动 '+pct(s.vol)+'，异常跳动 '+pct(s.jump);
 case 'H':return '有效结算 '+s.days+' 天，三年基准 '+s.target+' 个交易日';
 case 'I':return scores.I==null?'缺少相同起止日的有效净值和指数收盘价':
  s.base+' 至 '+s.last+'，Bot 年化 '+pct(s.annual)+'，中证全指全收益 年化 '+pct(s.indexAnnual)+'，相差 '+number(s.edge)+' 个百分点';
 case 'V':return scores.V==null?'需完整月份和连续 20 个交易日的收益记录':
  '月度峰值第 90 百分位 · 5 日 '+pct(s.p5)+'，20 日 '+pct(s.p20);
 case 'E':return scores.E==null?'尚无可比较的指数下跌日':
  '指数下跌 '+s.downDays+' 天，Bot 日均 '+pct(s.botDown)+'，中证全指全收益 日均 '+pct(s.indexDown)+
   (s.weightDays?'。收盘平均仓位 '+pct(s.downWeight)+'（覆盖 '+s.weightDays+'/'+s.downDays+' 天）':'。暂无对应收盘仓位');
 case 'S':return '关注 '+s.follows+' 人，克隆 '+s.clones+' 人 · 本月满分基准 '+s.limits.join(' / ')+' 人';
 }
}
function point(i:number,r:number){
 const a=i*Math.PI/3;
 return [200+Math.sin(a)*r,177-Math.cos(a)*r] as const;
}
const coords=(i:number,r:number)=>point(i,r).join(',');
function Radar({scores,select}:{scores:Rating['scores'];select:(k:Axis)=>void}){
 const values=axes.map(([k])=>scores[k]);
 return <svg className="cr-radar" viewBox="0 0 400 354" role="group" aria-label="CHIVES 六维雷达图，满分五分">
   {[1,2,3,4,5].map(v=><polygon key={v} className="cr-grid" points={axes.map((_,i)=>coords(i,21*v)).join(' ')}/>)}
   {axes.map(([k],i)=><path key={k} className="cr-grid" d={'M200 177L'+coords(i,105)}/>)}
   {values.every(v=>v!=null)&&<polygon className="cr-shape" points={values.map((v,i)=>coords(i,v!*21)).join(' ')}/>}
   {axes.map(([k,label],i)=>{
     const v=scores[k],next=values[(i+1)%6], [x,y]=point(i,21*(v??0)),[tx,ty]=point(i,158);
     return <g key={k} role="button" tabIndex={0} aria-label={label+' '+display(v)} onClick={()=>select(k)}
       onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select(k);}}}>
       <title>{label} · {display(v)}</title>
       {v!=null&&next!=null&&<path className="cr-edge" d={'M'+x+','+y+'L'+coords((i+1)%6,next*21)}/>}
       {v!=null&&<circle cx={x} cy={y} r="4.5"/>}
       <text x={tx} y={ty-3}>{k} {label}</text>
       <text className="cr-value" x={tx} y={ty+16}>{display(v)}</text>
     </g>;
   })}
 </svg>;
}

export function ChivesRating({base,seq,followed}:{base:string;seq:number;followed:boolean}){
 const [data,update]=useState<ResponseData>(),[failed,fail]=useState(false),[attempt,retry]=useState(0);
 useEffect(()=>{
   const controller=new AbortController();
   let timer:ReturnType<typeof setTimeout>,tries=0;
   fail(false);update(undefined);
   async function read(){
     try{
       const res=await fetch(appPath('/api/chivesmcp/market/site-rating/'+base),{signal:controller.signal,cache:'no-store'});
       if(!res.ok)throw Error();
       const body:ResponseData=await res.json();
       if(controller.signal.aborted)return;
       if(!body.rating&&!body.pending)throw Error();
       if(body.rating&&!body.rating.source?.includes('H00985')){
         update({pending:true,rating:null});
         if(++tries<6)timer=setTimeout(read,3000);
         return;
       }
       update(body);
       if(body.pending&&++tries<6)timer=setTimeout(read,3000);
     }catch{if(!controller.signal.aborted)fail(true);}
   }
   void read();
   return ()=>{controller.abort();clearTimeout(timer);};
 },[base,seq,attempt,followed]);
 const r=data?.rating;
 const select=(k:Axis)=>document.getElementById('rating-'+k)?.focus();
 return <section className="cr" aria-label="CHIVES 六维评测">
   <div className="cr-title"><h2>CHIVES 六维评测</h2><small>模拟盘 · 单项满分 5.0</small></div>
   {(failed||data?.pending)&&<div role="status">{failed?'暂时无法读取评测':'正在更新评分'} <button onClick={()=>retry(n=>n+1)}>重新读取</button></div>}
   {!data&&!failed&&<p role="status">正在读取六维评测…</p>}
   {r&&<>
     <div className="cr-overview">
       <Radar scores={r.scores} select={select}/>
       <div className="cr-copy">
         <small>{r.stats.replayDays!=null
           ?<>共 {r.stats.days} 个结算日 · 历史模拟 {r.stats.replayDays} 天 · 上线后模拟盘 {r.stats.days-r.stats.replayDays} 天</>
           :<>上线后模拟盘 · {r.stats.days} 个结算日</>}</small>
         <h3>{r.stats.first?r.stats.first+' 至 '+r.stats.last:'等待首份结算记录'}</h3>
         {r.stats.unsettledDay&&<small>{r.stats.unsettledDay} 尚未结算，暂未计入评测。</small>}
         {r.stats.edge!=null&&<p>同期年化收益率为 <b>{pct(r.stats.annual)}</b>，{r.stats.edge===0?'与中证全指全收益 持平':(r.stats.edge>0?'领先':'落后')+'中证全指全收益 '+number(Math.abs(r.stats.edge))+' 个百分点'}。</p>}
         {!!r.stats.downDays&&<p>中证全指全收益 下跌的 {r.stats.downDays} 天里，指数日均 {pct(r.stats.indexDown)}，Bot 日均 <b>{pct(r.stats.botDown)}</b>。</p>}
         {r.stats.days>0&&r.stats.days<245&&<small>区间不足一年，短期波动会放大年化结果。</small>}
         {axes.some(([k])=>r.scores[k]==null)&&<p><small>待评维度留空，不以零分替代。点击维度查看依据。</small></p>}
         <details><summary>评分说明</summary><p>CHIVES 从走势、历史、相对收益、爆发、防守和社区认可六方面刻画 Bot。各项独立计分，人气不影响收益评分。模拟结果不代表未来表现。</p>
         {r.stats.replayThrough&&<p>历史模拟截至 {r.stats.replayThrough}，之后按上线模拟盘的结算记录接续。历史模拟可能受事后选参影响，不能视作上线时长。</p>}
         <small>{r.source} · {r.stats.matched} 个匹配收益日 · {r.version} · 账本 #{r.ledger} · {new Date(r.generated).toLocaleString('zh-CN')}</small></details>
       </div>
     </div>
     <div className="cr-list">{axes.map(([k,label,en,description])=>
       <section id={'rating-'+k} tabIndex={-1} key={k}>
         <small>{k} · {en}</small><h3>{label}<b>{display(r.scores[k])}</b></h3>
         <div className="cr-track">{r.scores[k]!=null&&<i style={{width:r.scores[k]!*20+'%'}}/>}</div>
         <p>{evidence(r,k)}</p><small>{description}</small>
       </section>)}</div>
   </>}
 </section>;
}
