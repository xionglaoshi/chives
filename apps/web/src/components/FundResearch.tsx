import {Component,useMemo,useRef,useState,type ReactNode} from 'react';
import type {FundStudy,StudyReview} from '@chives/server/protocol';
import {useAllShare} from './useAllShare';
import {desk} from './deskApi';
import './FundResearch.css';

export function StudyButton({id,name}:{id:string;name:string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [data,show]=useState<FundStudy>();
  const [message,set]=useState('');
  const [reviews,update]=useState<StudyReview[]>([]);
  async function open(){
    dialog.current?.showModal();
    set('读取研究数据中…');
    try{
      const result=await desk<{research:FundStudy|null;experiments:StudyReview[]}>('bot-research?botId='+encodeURIComponent(id));
      update(result.experiments);
      if(result.research)show(result.research);else set('尚未收录历史试验');
    }catch{set('研究档案暂不可用，请关闭后重试。');}
  }
  return <><button className="bot-info__guide" type="button" aria-haspopup="dialog" onClick={()=>void open()}>研究看板</button>
    <dialog ref={dialog} aria-label={name+'研究看板'} className="bot-info__modal study-dialog" onClose={()=>show(undefined)}>
      <header><h2>{name} · 研究看板</h2><button type="button" onClick={()=>dialog.current?.close()} aria-label="关闭研究看板">关闭</button></header>
      {data?<FundResearch study={data} reviews={reviews}/>:<p>{message}</p>}
    </dialog></>;
}
// Public packages can come from older or independently implemented clients.
export class FundResearch extends Component<{study:FundStudy;reviews?:StudyReview[]|undefined;publishedIndex?:number[]|undefined}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<p role="alert">研究数据不完整，无法绘图。</p>:<Study {...this.props}/>;}
}
type Trial=FundStudy['trials'][number];
const pct=(x:number)=> (x*100).toFixed(2)+'%';
const yuan=(x:number)=>x.toLocaleString('zh-CN',{maximumFractionDigits:2});
const points=(v:number[],dd:boolean)=>{
  let peak=v[0]!;
  return v.map(x=>{peak=Math.max(x,peak);return x/(dd?peak:v[0]!)-1;});
};
function Study({study:s,reviews=[],publishedIndex}:{study:FundStudy;reviews?:StudyReview[]|undefined;publishedIndex?:number[]|undefined}){
  const reference=useAllShare();
  // Old public packages may have normalized an entirely different index.
  const benchmark=publishedIndex?.length===s.dates.length?publishedIndex:reference?s.dates.map(d=>reference.prices.get(d)??0):
    s.benchmarkCode==='H00985'?s.benchmark:s.dates.map(()=>0);
  const [id,pick]=useState(s.primary);
  const [dd,toggle]=useState(false);
  const end=s.dates.length-1;
  const [day,move]=useState(end);
  const selected=s.trials.find(t=>t.id===id)!;
  const compare=s.trials.find(t=>t.id===(id==='P1'?s.primary:'P1'));
  // Use the account's actual elapsed days, even when the interval spans a leap day.
  const years=Math.max(1,(Date.parse(s.dates[end]!)-Date.parse(s.dates[0]!))/86400000)/365.25;
  const cagr=(t:Trial)=>(t.nav[end]!/t.nav[0]!)**(1/years)-1;
  const loss=(t:Trial)=>-Math.min(...points(t.nav,true));
  const lines=[{label:id,data:selected.nav,color:'#058777'},...(compare&&compare!==selected?[{label:compare.id,data:compare.nav,color:'#cc8033'}]:[]),
    ...(benchmark.every(n=>n>0)?[{label:'中证全指全收益',data:benchmark,color:'#8792b5'}]:[])].map(x=>({...x,v:points(x.data,dd)}));
  const all=lines.flatMap(x=>x.v),hi=Math.max(0,...all),lo=Math.min(0,...all);
  const y=(n:number)=>14+(hi-n)/Math.max(hi-lo,.001)*164,x=(i:number)=>58+i/end*688;
  const tabs=['方案比较','逐笔成交','个股损益','复测与压力','入围信号',...s.grids.map(g=>g.stage+'参数'),'迭代记录'];
  const [tab,setTab]=useState(0);
  const [page,go]=useState(0);
  const [filter,filterBy]=useState('');
  const select=(key:string)=>{pick(key);go(0);filterBy('');};
  const symbol=(i:number)=>s.symbols[i]!.slice().reverse().join(' ');
  const grid=s.grids[tab-5];
  const count=s.grids.reduce((n,g)=>n+g.rows.length/12,0);
  const combinations=useMemo(()=>{
    const data:ReactNode[][]=[];
    if(grid)for(let j=0;j<grid.rows.length;j+=12){
      const at=(k:number)=>parseInt(grid.rows.slice(j+k,j+k+3),36);
      data.push([1+j/12,grid.left[at(0)],grid.right[at(3)],pct((at(6)-10000)/10000),pct(at(9)/10000)]);
    }
    return data;
  },[grid]);
  let columns:string[]=[],rows:ReactNode[][]=[];
  const label=(t:Trial)=>t.id+(t.id===s.primary?' · 采用':'');
  if(tab===0){
    columns=['方案','复合年化','最大回撤','期末资产 / 元','成交','固定入场年化'];
    rows=s.trials.map(t=>[<button type="button" onClick={()=>select(t.id)} aria-pressed={id===t.id}>{label(t)}</button>,
      pct(cagr(t)),pct(loss(t)),yuan(t.nav[end]!),t.fills.length,t.locked===null?'—':pct(t.locked)]);
  }else if(tab===1){
    columns=['成交日','证券','动作','原因','数量','价格','费用 / 元','触发日'];
    rows=selected.fills.map(([d,i,r,q,p,f,k])=>[<button type="button" onClick={()=>move(d)}>{s.dates[d]}</button>,symbol(i),q>0?'买入':'卖出',r,yuan(Math.abs(q)),yuan(p),yuan(f),s.dates[k]??'—']);
  }else if(tab===2){
    columns=['证券','累计损益 / 元','占初始资金'];
    rows=selected.pnl.slice().sort((a,b)=>b[1]-a[1]).map(([i,v])=>[symbol(i),yuan(v),pct(v/1e6)]);
  }else if(tab===3){
    columns=['试验条件','区间收益','复合年化','最大回撤'];
    rows=s.checks.filter(a=>a[0]===id).map(([,name,r,c,d])=>[name,pct(r),pct(c),pct(d)]);
  }else if(tab===4){
    columns=['信号日','证券','评分','前期评分','市净率分位','距年高点','60日涨跌'];
    rows=s.qualified.map(([d,i,a,b,p,l,r])=>[s.dates[d],symbol(i),a,b??'—',pct(p),pct(l),pct(r)]);
  }else if(grid){
    columns=['序号',tab===5?'初筛 / 排序 / 席位':'防御 / 弱股退出','卖出参数','复合年化','最大回撤'];
    rows=combinations;
  }
  else if(tab===tabs.length-1){
    columns=['日期','阶段','区间','结论','原版收益','候选收益','原版回撤','候选回撤','卖出笔数'];
    rows=reviews.slice().reverse().map(r=>[r.date,r.stage,r.start+' 至 '+r.end,r.result,
      ...[r.base,r.candidate,r.baseLoss,r.candidateLoss].map(v=>v==null?'—':pct(v)),r.sales??'—']);
  }
  if(filter)rows=rows.filter(r=>r.join(' ').toLowerCase().includes(filter.toLowerCase()));
  const size=12,last=Math.max(0,Math.ceil(rows.length/size)-1);
  const trades=selected.fills.filter(f=>f[0]===day);
  const changeTab=(i:number)=>{setTab(i);go(0);filterBy('');};
  return <section className="fund-study">
    <div className="fs-heading"><strong>创建前历史模拟</strong><span>{s.dates[0]} 至 {s.dates[end]} · {end+1} 个交易日</span>
      <select aria-label="查看方案" value={id} onChange={e=>select(e.target.value)}>{s.trials.map(t=><option key={t.id} value={t.id}>{label(t)}</option>)}</select></div>
    <div className="fs-kpis">{[['复合年化',pct(cagr(selected))],['最大回撤',pct(loss(selected))],['期末资产 / 万元',(selected.nav[end]!/10000).toFixed(2)],['成交笔数',selected.fills.length]].map(([a,b])=><div key={a}><small>{a}</small><b>{b}</b></div>)}</div>
    <div className="fs-controls">{['累计收益','回撤'].map((l,i)=><button type="button" key={l} aria-pressed={dd===!!i} onClick={()=>toggle(!!i)}>{l}</button>)}
      <strong>{s.dates[day]}</strong>{lines.map(l=><span key={l.label}><i style={{background:l.color}}/>{l.label} {pct(l.v[day]!)}</span>)}</div>
    <svg viewBox="0 0 760 194" role="img" aria-label={id+'与中证全指全收益的'+(dd?'回撤':'累计收益')+'比较'}
      onPointerMove={e=>{const box=e.currentTarget.getBoundingClientRect();move(Math.max(0,Math.min(end,Math.round(((e.clientX-box.left)/box.width*760-58)*end/688))));}}>
      {[0,1,2,3,4].map(i=>{const v=hi-(hi-lo)*i/4;return <g key={i}><path d={'M58 '+y(v)+'H746'} stroke="currentColor" opacity=".12"/>
        <text x="49" y={y(v)+4} fontSize="11" textAnchor="end" fill="currentColor">{(v*100).toFixed(1)}%</text></g>;})}
      {lines.slice().reverse().map(l=><polyline key={l.label} fill="none" stroke={l.color} strokeWidth={l.label===id?2.3:1.4} points={l.v.map((v,i)=>x(i).toFixed(2)+','+y(v).toFixed(2)).join(' ')}/>)}
      {selected.fills.map(([d,,reason,quantity],j)=><circle key={j} cx={x(d)} cy={y(lines[0]!.v[d]!)} r="2.7" stroke="white" strokeWidth=".8" fill={quantity>0?'#098479':'#c27630'}><title>{s.dates[d]} · {reason}</title></circle>)}
      <path d={'M'+x(day)+' 10V182'} stroke="currentColor" opacity=".5" strokeDasharray="3 3"/>
      {lines.map(l=><circle key={l.label} cx={x(day)} cy={y(l.v[day]!)} r="3.5" fill={l.color}/>)}
    </svg>
    <div className="fs-range">{s.dates[0]}<input type="range" aria-label="历史交易日" min="0" max={end} value={day} onChange={e=>move(+e.target.value)}/>{s.dates[end]}</div>
    <details className="fs-events" open={trades.length>0}>
      <summary>{s.dates[day]} · 当日资产 {yuan(selected.nav[day]!)} 元 · {trades.length?trades.length+' 笔成交':'无成交'}</summary>
      {trades.map(([,i,r,q,p],k)=><div key={k}>{symbol(i)}&#x3000;{q>0?'买入':'卖出'} {yuan(Math.abs(q))} 股 × {yuan(p)} 元&#x3000;{r}</div>)}
    </details>
    <p>绿点买入，橙点卖出。初始 100 万元 · {s.trials.length} 套逐日方案 · {s.checks.length} 项复测 · {yuan(count)} 组参数。采用 {s.primary}，样本内筛选有过拟合风险。{benchmark.some(n=>!n)?'基准行情不全，已隐藏中证全指全收益。':''}历史模拟与后续账户的成交环境可能不同。</p>
    <div className="fs-controls">{tabs.map((l,i)=><button type="button" key={l} aria-pressed={tab===i} onClick={()=>changeTab(i)}>{l}</button>)}</div>
    {tab===0&&<p>点击方案可切换上方曲线。固定入场年化使用相同的初始买入标的、时点和数量，用于比较退出效果。</p>}
    {tab===tabs.length-1&&<p>{reviews.length?'这是创建后的模拟经营记录。历史对照用于筛选，独立验证通过后才可换版。市场保留最近 260 条摘要。':'尚无创建后的复盘记录。每周复盘会在这里留下结论，提出修改后可对照原版和候选版。'}</p>}
    {tab===1&&<p>点击成交日定位曲线。触发日缺失显示为「—」。</p>}
    {tab===4&&<p>初筛候选池包含未成交标的，按信号日列示。</p>}
    {grid&&<p>{tab===5?'w 后三项为市净率分位上限、距年高点跌幅下限、60 日涨幅上限，单位为 %。jump 按评分改善幅度排序。':'W 后三项为持有日数、亏损幅度及落后指数幅度。卖出参数依次为启动涨幅、观察天数、回撤、估值倍数百分比、收紧条件、比较价比例、收紧后回撤和卖出范围。'} 结果按原试验顺序列示。</p>}
    <div className="fs-controls">{tab!==0&&<input aria-label="筛选记录" type="search" placeholder="输入关键词筛选" value={filter} onChange={e=>{go(0);filterBy(e.target.value);}}/>}
      <span>共 {yuan(rows.length)} 条</span><button type="button" disabled={!page} onClick={()=>go(page-1)}>上一页</button>
      {page+1} / {last+1}<button type="button" disabled={page===last} onClick={()=>go(page+1)}>下一页</button></div>
    <div className="fs-table"><table><thead><tr>{columns.map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.slice(page*size,page*size+size).map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table></div>
  </section>;
}
