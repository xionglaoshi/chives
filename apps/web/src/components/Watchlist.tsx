import {StockQuoteLink} from './StockQuoteLink';
import {useEffect,useState} from 'react';
import {useSecuritySearch} from './useSecuritySearch';
import {securityLabel} from './securityLabel';
import {EstimateHeading,estimateLabels} from './EstimateHeading';
import {EstimateCell,estimatePending,type EstimateRange,type EstimateKind} from './ValuationRange';
import {desk} from './deskApi';
import './Watchlist.css';

type Entry={code:string;name:string;estimate:EstimateRange|null};
type Quote={price:number;changePct?:number;basis:string};
const fmt=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});

function WatchPrices({code,latest}:{code:string;latest:EstimateRange|null|undefined}) {
  const [quote,setQuote]=useState<Quote|null>(null);
  useEffect(()=>{
    let active=true;
    const refresh=()=>void desk<Quote|null>('holdings','POST',{action:'quote',code})
      .then(result=>{if(active)setQuote(result);}).catch(()=>{if(active)setQuote(null);});
    refresh();
    const timer=window.setInterval(refresh,60000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[code]);
  const price=quote?.price;
  const hasPrice=typeof price==='number' && Number.isFinite(price) && price>0;
  const change=quote?.changePct;
  return <>
    <div>{quote && hasPrice ? <>
      <strong>{fmt.format(price)}</strong>{change!==undefined &&
        <span className={change>0?'watchlist-up':change<0?'watchlist-down':''}> {change>0?'+':''}{fmt.format(change)}%</span>}
      <small>{quote.basis}</small>
    </> : '暂无行情'}</div>
    <div><small className="watchlist-mobile-label">{estimateLabels.value}</small>
      <EstimateCell kind="value" estimate={latest} price={price??null}/>
    </div>
  </>;
}

export function Watchlist({onConversation,holdingCodes}:{onConversation:()=>void;holdingCodes:string[]}) {
   const [entries,setEntries]=useState<Entry[]|null>(null);
  const [search,setSearch]=useState('');
  const [adding,setAdding]=useState(false);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const held = new Set(holdingCodes.map(code=>code.trim().toUpperCase()));
  const others = entries?.filter(entry=>!held.has(entry.code.trim().toUpperCase()));
  const refresh=async()=>setEntries(await desk<Entry[]>('watchlist'));
  useEffect(()=>{
    void refresh().catch(error=>setNotice(String(error)));
    const timer=window.setInterval(()=>void refresh().catch(()=>{}),3000);
    return ()=>window.clearInterval(timer);
  },[]);
  const {matches,loading,failed}=useSecuritySearch(adding,search,true);
  async function measure(code:string,kind:EstimateKind){
    const estimate=await desk<EstimateRange>('watchlist','POST',{action:'estimate',code,kind});
    setEntries(current=>current?.map(e=>e.code===code?{...e,estimate}:e)??null);
  }
  async function act(action:string,code?:string) {
    if(action==='add' && code && held.has(code.trim().toUpperCase())){
      setAdding(false);setSearch('');setNotice('这只股票已通过持仓纳入自选股。');
      return;
    }
    setBusy(true);setNotice('');
    try {
      const result=await desk<{added?:string[]}>('watchlist','POST',{action,code});
      if(action==='screen'){onConversation();return;}
      if(action==='add'){
        setAdding(false);setSearch('');
        setNotice(result.added?.length?'已加入自选股。':'已在自选股中。');
      }
      await refresh();
    }catch(error){
      setNotice(error instanceof Error?error.message:String(error));
      if(action==='add')void refresh().catch(()=>{});
    }
    finally{setBusy(false);}
  }
  return <section className="watchlist" id="other-watchlist" aria-label="其他自选股">
    <header className="investment-section-header"><h2>其他自选股</h2><div className="watchlist-actions">
      <button disabled={busy} onClick={()=>void act('screen')}>股票筛选器</button>
      <button className="investment-primary" data-init-target="watchlist" disabled={busy} onClick={()=>setAdding(!adding)}>{adding?'收起添加':'添加关注'}</button>
    </div></header>
    {adding&&<div className="watchlist-search"><label>股票代码、拼音首字母或名称
      <input autoFocus value={search} onChange={event=>setSearch(event.target.value)} placeholder="例如 002183、YYT 或 怡亚通"/>
    </label>{matches.map(stock=><button key={stock.code} disabled={busy} onClick={()=>void act('add',stock.code)}>{securityLabel(stock)}</button>)}
    {search.trim()&&!matches.length&&<small role="status">{loading?'正在加载证券名录…':failed?'无法加载证券名录，请重新打开添加。':'未找到匹配的沪深北证券。'}</small>}</div>}
    {notice&&<p role="status">{notice}</p>}
    {!others?<p>正在读取关注列表…</p>:others.length===0?<p>暂无其他自选股。</p>:
    <div className="watchlist-grid">
      <div className="watchlist-heading"><span>股票</span><span>行情</span>{(['value','outlook'] as const).map(kind=>
        <EstimateHeading key={kind} kind={kind} stocks={others.map(e=>({...e,pending:estimatePending(e.estimate?.[kind])}))} measure={measure}/>)}<span>操作</span></div>
      {others.map(entry=>{
        const latest=entry.estimate;
        return <article className="watchlist-row" key={entry.code}>
          <div><StockQuoteLink code={entry.code} name={entry.name}/></div>
          <WatchPrices code={entry.code} latest={latest}/>
          <div><small className="watchlist-mobile-label">{estimateLabels.outlook}</small>
            <EstimateCell kind="outlook" estimate={latest}/></div>
          <div className="watchlist-row-actions">
            <button type="button" disabled={busy} title="移出自选股" aria-label={'移出 '+entry.name} onClick={()=>void act('remove',entry.code)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v6m4-6v6"/>
              </svg>
            </button>
          </div>
        </article>;
      })}
    </div>}
  </section>;
}
