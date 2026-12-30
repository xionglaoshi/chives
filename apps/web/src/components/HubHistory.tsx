import definitions from '../../../../config/fund-native-parameters.json?raw';

type Metrics={annualized:number;cumulativeReturn:number;maximumDrawdown:number;completedSales:number;winRate:number|null};
type Study={effectiveDay:string;from:string;through:string;sessions:number;before:Metrics;after:Metrics};
export type ReleaseEntry={version:string;published_at:string;executor?:string;
 changes?:{key:string;before:unknown;after:unknown}[];study?:Study};
const labels=JSON.parse(definitions) as Record<string,Record<string,{label:string}>>;
const percent=(n:number|null)=>n==null?'—':(n*100).toFixed(2)+'%';
const show=(v:unknown)=>v==null?'未设置':String(v);
function Comparison({study:s}:{study:Study}){
 return <div style={{overflowX:'auto'}}>
  <p>作者回测 · {s.from} 至 {s.through} · {s.sessions} 个交易日</p>
  <table><thead><tr><th>策略</th><th>回测年化</th><th>累计收益</th><th>最大回撤</th><th>卖出笔数</th><th>盈利卖出占比</th></tr></thead>
   <tbody>{[s.before,s.after].map((m,i)=><tr key={i}><td>{i?'调整后':'调整前'}</td>
    <td>{percent(m.annualized)}</td><td>{percent(m.cumulativeReturn)}</td><td>{percent(m.maximumDrawdown)}</td>
    <td>{m.completedSales}</td><td>{percent(m.winRate)}</td></tr>)}</tbody>
  </table>
  <small>策略生效于 {s.effectiveDay} · 作者本地历史回测，按 252 个交易日年化，不计入市场排名。</small>
 </div>;
}
export function HubHistory({versions}:{versions:ReleaseEntry[]}){
 return <section className="hub-records">
  <h3>策略优化与版本历史</h3>
  {versions.map((v,i)=><article className="hub-card" key={v.version}>
   <strong>{v.version} · {new Date(Date.parse(v.published_at)+28800000).toISOString().slice(0,10)}</strong>
   {v.changes?.length?<ul>{v.changes.map(c=>{
    const key=c.key.split('.').at(-1)!;
    const label=c.key.startsWith('nativeParameters.')?labels[v.executor??'']?.[key]?.label:undefined;
    return <li key={c.key}>{label??c.key}&#x3000;{show(c.before)} → {show(c.after)}</li>;
   })}</ul>:<p>{i===versions.length-1?'首个可见发行版本':'交易规则和参数未变化'}</p>}
   {v.study?<Comparison study={v.study}/>:<small>暂无公开的同区间回测对照</small>}
  </article>)}
 </section>;
}
