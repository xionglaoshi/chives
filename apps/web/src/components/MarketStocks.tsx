import {useEffect,useState} from 'react';
import {appPath} from '../appPath';
import {StockQuoteLink} from './StockQuoteLink';
import './MarketStocks.css';

type Stock={code:string;name:string;shares?:number;cost?:number;close?:number;budget?:number;reason?:string;side?:string;price?:number|null;status?:string;realizedPnl?:number|null;date?:string;at?:string;signal?:string;category?:string;hits?:number;total?:number};
type Quote={code:string;price:number;prev_close:number;quote_time:string;volume_shares:number;volume_ratio:number|null;limit_up:number;limit_down:number};
type Batch={quotes:Quote[];stale:boolean};
const fmt=(n?:number|null)=>n==null||!Number.isFinite(n)?'—':n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const clock=(t:string)=>t.includes('T')&&Number.isFinite(Date.parse(t))?new Date(t).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):t;
function change(n:number|null){
 return n==null?'—':<span className={n>0?'ms-up':n<0?'ms-down':''}>{n>0?'+':''}{fmt(n*100)}%</span>;
}
export function MarketStocks({items,kind,equity,touch}:{touch?:boolean;items:Stock[];kind:'positions'|'research'|'plans'|'trades';equity?:number|null|undefined}){
 const codes=[...new Set(items.map(x=>x.code).filter(c=>/^\d{6}\.(SH|SZ|BJ)$/.test(c)))].join(',');
 const [batch,set]=useState<Batch>();
 useEffect(()=>{
   set(undefined);
   if(!codes)return;
   const controller=new AbortController();
   async function load(){
     try{
       const res=await fetch(appPath('/api/chivesmcp/market/site-quotes?codes='+encodeURIComponent(codes)),{signal:controller.signal,cache:'no-store'});
       if(!res.ok)throw Error();
       const result:Batch=await res.json();
       if(!controller.signal.aborted)set(result);
     }catch{if(!controller.signal.aborted)set({quotes:[],stale:false});}
   }
   void load();
   const timer=setInterval(()=>{if(!document.hidden)void load();},60000);
   return ()=>{controller.abort();clearInterval(timer);};
 },[codes]);
 const activity=kind==='trades'&&items.some(x=>x.status!=null);
 const projected=(kind==='plans'||kind==='research')&&items.some(x=>x.category!=null);
 const orderReasons=kind==='plans'&&projected&&items.some(x=>x.reason);
 const labels=['股票 / 代码','最新价','涨跌幅',...{
   positions:['持股数','成本均价','标记价','持仓市值','仓位','浮盈亏率'],
   plans:projected?['阶段','买入信号','信号时点','参考股价','买入预算','占总资产',...(orderReasons?['计划理由']:[])]:['买入预算','占总资产','计划理由'],
   research:projected?[touch?'范围':'阶段',touch?'触板日收盘':'参考股价',touch?'最近触板':'观察日','昨收','量比','成交量（万股）','涨停价','跌停价']:['昨收','成交量（万股）','量比','涨停价','跌停价'],
   trades:[activity?'记录时间':'成交时间','方向','成交价','股数','成交额','费用',...(activity?['执行结果']:[])]
 }[kind]];
 return <section className="market-stocks">
   <div className="ms-caption"><span>点击股票名称查看东方财富行情 ↗</span>
   <span>{!codes?'暂无行情':!batch?'行情读取中…':!batch.quotes?.length?'行情暂不可用':batch.stale?'缓存行情 · 请核对报价时间':'行情每分钟刷新 · 北京时间'}{kind==='positions'?' · 仓位与盈亏按上报标记价计算':''}</span></div>
   <table><thead><tr>{labels.map(l=><th key={l}>{l}</th>)}</tr></thead><tbody>
   {items.map((x,i)=>{
     const q=batch?.quotes?.find(a=>a.code===x.code);
     const value=x.shares&&x.close?x.shares*x.close:null;
     const cells=[
       <StockQuoteLink key="name" code={x.code||''} name={x.name}/>,
       <span key="quote"><b>{fmt(q?.price)}</b>{q&&<small title={q.quote_time}>{new Date(q.quote_time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}</small>}</span>,
       change(q&&q.prev_close>0?q.price/q.prev_close-1:null),
       ...{
         positions:[x.shares?.toLocaleString(),fmt(x.shares&&x.cost!=null?x.cost/x.shares:null),fmt(x.close),fmt(value),value&&equity?fmt(value/equity*100)+'%':'—',change(value&&x.cost?value/x.cost-1:null)],
         plans:projected?[x.category,<b key="hits">{x.total?x.hits+' / '+x.total:'已委托'}</b>,x.signal||x.date||'—',
           fmt(x.price),fmt(x.budget),equity&&x.budget!=null?fmt(x.budget/equity*100)+'%':'—',...(orderReasons?[x.reason||'—']:[])]:[fmt(x.budget),equity&&x.budget!=null?fmt(x.budget/equity*100)+'%':'—',x.reason||'—'],
         research:projected?[x.category,fmt(x.price),x.date||'—',fmt(q?.prev_close),fmt(q?.volume_ratio),
           fmt(q?.volume_shares!=null?q.volume_shares/10000:null),fmt(q?.limit_up),fmt(q?.limit_down)]:[fmt(q?.prev_close),fmt(q?.volume_shares!=null?q.volume_shares/10000:null),fmt(q?.volume_ratio),fmt(q?.limit_up),fmt(q?.limit_down)],
         trades:[<span key="time">{x.date}<small>{clock(x.at||'')}</small></span>,<b key="side" className={x.side==='买入'?'ms-up':'ms-down'}>{x.side}</b>,fmt(x.price),x.shares?.toLocaleString(),fmt(x.price&&x.shares?x.price*x.shares:null),fmt(x.cost),
           ...(activity?[<span key="status">{x.status}{x.realizedPnl!=null&&<small>已实现 {fmt(x.realizedPnl)} 元</small>}</span>]:[])]
       }[kind]];
     return <tr key={x.code+'/'+i}>{cells.map((cell,j)=><td key={labels[j]} data-label={labels[j]} className={['执行结果','计划理由'].includes(labels[j]??'')?'ms-reason':''}>{cell}</td>)}</tr>;
   })}
   </tbody></table>
 </section>;
}
