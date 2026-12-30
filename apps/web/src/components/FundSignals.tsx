import type {FundSignalProof} from '@chives/server/protocol';
import {StockQuoteLink} from './StockQuoteLink';

export function referenceText(stock:{name:string;code:string;category:string},group:string,p:FundSignalProof){
  const checks=p.checks.map(x=>x.stage+' · '+x.label+' '+x.actual+'（要求 '+x.target+'，'+(x.status??(x.passed==null?'缺少数据':x.passed?'满足':'未满足'))+'）'+x.why);
  return [stock.name+' '+stock.code+' · '+group+' · '+stock.category,p.asOf+' · '+p.source+' · 版本 '+p.version,
    p.reason,...checks,p.next,p.order,...(p.lastVerified?['上次实测（仅供回顾） '+p.lastVerified.at+' '+p.lastVerified.summary]:[])].join('\n');
}

export function FundSignals({stock,proof,group,stale,onQuote}:{stock:{name:string;code:string;category:string};
  proof:FundSignalProof;group:string;stale:boolean;onQuote:((value:string)=>void)|undefined}){
  const selling=group==='等待卖出'||group==='当前持仓';
  const action=selling?'卖出':'买入';
  const unknown=proof.checks.filter(c=>c.stage===action&&c.passed==null).length;
  const observed=proof.total>unknown;
  const last=proof.lastVerified;
  const sections=group==='正在调研'?['调研',action,'限制']:[action,'限制','调研'];
  return <div className="fd-proof">
    <header className="fd-proof-title">
      <StockQuoteLink name={stock.name} code={stock.code}/>
      <span>{group} · {proof.asOf}</span>
    </header>
    {stale&&<p role="status">名单已更新，以下保留打开时的记录。</p>}
    <section className="fd-proof-summary">
      <div><strong>{observed?<>{proof.hits} <small>/ {proof.total}</small></>:'—'}</strong>
        <span>{observed?action+'信号满足'+(unknown?' · '+unknown+' 项无读数':''):proof.state??action+'信号待观测'}</span></div>
      <div><b>{proof.order}</b><p>{proof.reason}</p></div>
    </section>
    <h3>{selling?'何时减仓或退出':'还在等什么'}</h3>
    <p>{proof.next}</p>
    {last&&<details className="fd-last-check">
      <summary>上次实测 · {last.at}</summary>
      <p>{last.summary}。仅供回顾，不计入当前信号。</p>
      {last.checks.map((c,i)=><p key={i}>{c.label} · {c.actual} · {c.passed?'满足':'未满足'}</p>)}
    </details>}
    {sections.map(section=>{
      const rows=proof.checks.filter(c=>c.stage===section);
      if(!rows.length)return null;
      return <section className="fd-proof-section" key={section}>
        <h3>{section==='限制'?'交易限制与时机':section==='调研'?'调研依据':section+'信号'}</h3>
        {rows.map((c,i)=><div className="fd-check" key={i}>
          <div><b>{c.label}</b><p>{c.why}</p></div>
          <dl><div><dt>当前</dt><dd>{c.actual}</dd></div><div><dt>{c.status==='已核实'?'依据':'要求'}</dt><dd>{c.target}</dd></div></dl>
          <span data-result={c.passed==null?'unknown':c.passed?'yes':'no'}>{c.status??(c.passed==null?'缺少数据':c.passed?'满足':'未满足')}</span>
        </div>)}
      </section>;
    })}
    <footer><span title={proof.version}>{proof.source}</span>
      {onQuote&&<button type="button" className="fd-black" onClick={()=>onQuote((stale?'打开时的记录，名单已更新。\n':'')+referenceText(stock,group,proof))}>在会话里引用</button>}
    </footer>
  </div>;
}
