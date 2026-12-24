import {useEffect,useRef,useState} from 'react';
import {MarkdownDocument} from './MarkdownDocument';
import charts from './strategy-guide-charts.json';
import titles from '../../../../docs/strategy/guides/titles.json';
import catalog from '../../../../config/fund-strategies.json';

type Chart={title:string;unit:string;caption:string;values:{label:string;value:number}[]};
const guideCharts:Record<string,Chart>=charts;
const guideTitles:Record<string,string>=titles;
export const strategyGuideTitle=(id:string,fallback:string)=>guideTitles[id]??fallback;
const guideFiles=import.meta.glob<string>('../../../../docs/strategy/guides/*.md',{
  query:'?raw',import:'default',
});
const bundledGuides=new Map(catalog.flatMap(({botId,id})=>
  Object.hasOwn(guideTitles,id)?[[botId,{id,title:guideTitles[id]!}] as const]:[]));
export const bundledStrategyGuide=(botId:string)=>bundledGuides.get(botId);

export function StrategyGuideDialog({strategy,onClose}:{
  strategy:{id:string;title:string;markdown?:string};onClose:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const element=dialog.current;
    if(element&&!element.open)element.showModal();
  },[]);
  return <dialog className="strategy-detail strategy-guide-dialog" ref={dialog} aria-label="策略详解" onClose={onClose}>
    <StrategyGuide id={strategy.id} title={strategy.markdown!==undefined?strategy.title:strategyGuideTitle(strategy.id,strategy.title)}
      source={strategy.markdown} close={()=>dialog.current?.close()}/>
  </dialog>;
}

function GuideChart({chart}:{chart:Chart}){
  const max=Math.max(...chart.values.map(row=>row.value));
  return <figure className="strategy-guide__chart">
    <figcaption>{chart.title} <small>虚构案例 · {chart.unit}</small></figcaption>
    <ul>
      {chart.values.map(({label,value})=><li key={label}>
        <span>{label}</span>
        <span className="strategy-guide__chart-track" aria-hidden="true"><i style={{width:(value/max*100)+'%'}} /></span>
        <b>{value}{chart.unit==='%'?'%':''}</b>
      </li>)}
    </ul>
    <p>{chart.caption}</p>
  </figure>;
}

export function StrategyGuide({id,title,close,source}:{id:string;title:string;close:()=>void;source?:string|undefined}){
  const [markdown,setMarkdown]=useState<string>();
  const [failed,setFailed]=useState(false);
  const sectionsRef=useRef<(HTMLElement|null)[]>([]);
  const headerRef=useRef<HTMLElement>(null);
  useEffect(()=>{
    if(source!==undefined)return;
    let active=true;
    const read=guideFiles['../../../../docs/strategy/guides/'+id+'.md'];
    if(!read){setFailed(true);return;}
    void read().then(value=>{if(active)setMarkdown(value);}).catch(()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[id,source]);

  const content=source??markdown;
  const intro=content?.split(/^## /m,1)[0]?.replace(/^# [^\n]+\n?/, '').trim();
  const sections=(content??'').split(/^## /m).slice(1).map(block=>{
    const newline=block.indexOf('\n');
    return newline<0?{title:block.trim(),body:''}:{title:block.slice(0,newline).trim(),body:block.slice(newline+1).trim()};
  });
  const navigate=(index:number)=>{
    const header=headerRef.current;
    const section=sectionsRef.current[index];
    const dialog=header?.closest('dialog');
    if(!header||!section||!dialog)return;
    dialog.scrollBy({top:section.getBoundingClientRect().top-header.getBoundingClientRect().bottom-12});
  };
  const chart=source===undefined&&Object.hasOwn(guideCharts,id)?guideCharts[id]:undefined;

  return <>
    <header className="strategy-guide__header" ref={headerRef}>
      <div className="strategy-guide__title">
        <h2>{title}</h2>
        <button type="button" onClick={close}>关闭</button>
      </div>
      {sections.length>0&&<nav aria-label="策略详解目录">
        {sections.map((part,index)=><button type="button" key={part.title} onClick={()=>navigate(index)}>{part.title}</button>)}
      </nav>}
    </header>
    {source!==undefined&&sections.length>0&&intro&&<MarkdownDocument>{intro}</MarkdownDocument>}
    {source===undefined&&failed?<p role="alert">暂时无法读取策略详解，请关闭后重试。</p>
      :!content?<p role="status">正在读取策略详解…</p>
      :sections.length===0?<MarkdownDocument>{content}</MarkdownDocument>
      :sections.map((part,index)=><section className="strategy-guide__section" key={part.title}
        ref={element=>{sectionsRef.current[index]=element;}}>
        <h3>{part.title}</h3>
        {chart&&part.title==='案例 · 规则示意'&&<GuideChart chart={chart}/>}
        {<MarkdownDocument>{part.body}</MarkdownDocument>}
      </section>)}
  </>;
}
