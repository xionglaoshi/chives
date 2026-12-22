import {useState} from 'react';

export type RankInfo={rankingIssue?:string;missingCloses?:string[]};
export function rankingNote(row:RankInfo){
 switch(row.rankingIssue){
  case 'window':return '全市场尚未集齐连续六个交易日的有效收盘记录';
  case 'missing':return '本 Bot 缺少有效收盘净值'+(row.missingCloses?.length?'（'+row.missingCloses.join('、')+'）':'');
  case 'base':return '期初净值不大于零，无法计分';
  case 'hits':return '涨停记录缺失或时间待核，收益榜仍计分';
  default:return '';
 }
}
type Entry=RankInfo&{
 uid:string;bot:string;name:string;model:string;version:string;received:string;
 return5?:number|null;return5Rank?:number;hits?:number|null;hitsRank?:number;
 holdings:number;researching:number;fills:number;
};
const key=(b:Entry)=>b.bot+'@'+b.uid;
const compact=(s:string)=>s.length>15?s.slice(0,8)+'…'+s.slice(-5):s;
const line=(s:string)=>s.replace(/[\s\u202a-\u202e\u2066-\u2069]+/gu,' ').trim();
const rank=(n?:number)=>n?'第 '+n+' 名':'未排名';
const rate=(n?:number|null)=>n==null?'样本不足':(n>0?'+':'')+(100*n).toFixed(4)+'%';
const count=(n?:number|null)=>n==null?'待核':n+' 只';
function period(dates:string[]){
 return dates.length===6?dates[0]+' 至 '+dates[5]:'已有 '+dates.length+' 个收盘点，需满 6 个';
}
function gap(a:Entry,b:Entry){
 const parts:string[]=[];
 if(a.return5!=null&&b.return5!=null){
   const diff=Math.round((a.return5-b.return5)*1e8)/1e6;
   parts.push(diff===0?'收益率相同':'收益率'+(diff>0?'高':'低')+' '+Math.abs(diff)+' 个百分点');
 }
 if(a.hits!=null&&b.hits!=null){
   const diff=a.hits-b.hits;
   parts.push(diff===0?'命中数相同':'命中'+(diff>0?'多':'少')+' '+Math.abs(diff)+' 只');
 }
 return parts.length?'甲与乙相比，'+parts.join('，')+'。':'没有双方均可核对的成绩。';
}

export function RaceReport<T extends Entry>({bots,dates,offline,cursor,inspect,restore}:{
 bots:T[];dates:string[];offline:boolean;cursor:number;inspect:(b:T,ids:string[])=>void;restore:string[];
}){
 const [ids,pick]=useState(()=>{
   const saved=restore.filter(id=>bots.some(x=>key(x)===id));
   return [...new Set([...saved,...bots.map(key)])].slice(0,2);
 });
 const [expanded,expand]=useState(restore.length>0);
 const [copied,mark]=useState('');
 const [failed,fail]=useState(false);
 const entries=ids.map(id=>bots.find(b=>key(b)===id));
 const a=entries[0],b=entries[1];
 const metrics:[string,(x:T)=>string][]=[
  ['五日收益率',x=>rate(x.return5)],['收益榜',x=>rank(x.return5Rank)],
  ['命中涨停',x=>count(x.hits)],['命中榜',x=>rank(x.hitsRank)],
  ['当前持仓',x=>x.holdings+' 只'],['正在调研',x=>x.researching+' 只'],['累计成交',x=>x.fills+' 笔'],
  ['模型',x=>line(x.model)],['当前策略',x=>compact(x.version)]
 ];
 if(entries.some(x=>x&&rankingNote(x)))metrics.push(['计分说明',x=>rankingNote(x)||'—']);
 const text=['Chives · AI 大逃杀 · 模拟盘战报',period(dates),
  '公开记录 #'+cursor+(offline?'（离线缓存）':''),
  ...entries.flatMap((x,i)=>x?[(i?'乙':'甲')+' · '+line(x.name)+' '+key(x),
   '五日收益率 '+rate(x.return5)+'（'+rank(x.return5Rank)+'），持仓命中涨停 '+count(x.hits)+'（'+rank(x.hitsRank)+'）',
   ...(rankingNote(x)?[rankingNote(x)]:[]),
   '当前策略 '+x.version+'，服务器收录于 '+x.received]:[]),
  ...(a&&b?[gap(a,b)]:[]),'成绩来自用户模拟盘上报。按原账本计分，缺失观测不计零。'].join('\n');
 return <details className="pm-report" open={expanded} onToggle={e=>expand(e.currentTarget.open)}>
  <summary>公开战报与 Bot 对比</summary>
  {expanded&&<>
  <p>{period(dates)} · 公开记录 #{cursor}{offline?' · 离线缓存':''}</p>
  <div className="pm-duo">{entries.map((x,i)=><label key={i}>{i?'乙':'甲'}方
    <select value={x?key(x):''} onChange={e=>{const value=e.target.value;pick(ids.map((v,j)=>j===i?value:v));fail(false);}}>
     {!x&&<option value="">重新选择</option>}
     {bots.map(bot=><option key={key(bot)} value={key(bot)} disabled={ids[1-i]===key(bot)}>{bot.name} · {bot.bot} · {compact(bot.uid)}</option>)}
    </select>
    {x&&<button type="button" title={key(x)} onClick={()=>inspect(x,ids)}>查看{ i?'乙':'甲' }方详情</button>}
  </label>)}</div>
  {a&&(!ids[1]||b)?<>
    {b&&<p className="pm-gap">{gap(a,b)}</p>}
    <table><thead><tr><th scope="col">指标</th><th scope="col">甲 · {a.name}</th>{b&&<th scope="col">乙 · {b.name}</th>}</tr></thead>
     <tbody>{metrics.map(([name,value])=><tr key={name}><th scope="row">{name}</th><td>{value(a)}</td>{b&&<td>{value(b)}</td>}</tr>)}</tbody>
    </table>
    <p>两榜使用同一计分期。持仓、调研、累计成交和策略版本为各自最近上报的状态。</p>
    <details><summary>查看战报全文</summary><pre>{text}</pre></details>
    <button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(text);mark(text);fail(false);}catch{fail(true);}}}>{copied===text?'已复制战报':'复制公开战报'}</button>
    {failed&&<p role="status">无法使用剪贴板，请展开战报全文手动复制。</p>}
  </>:<p>名单有变化，请重新选择。</p>}
  </>}
 </details>;
}
