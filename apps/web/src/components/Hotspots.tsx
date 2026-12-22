import {BoardIcon} from './BoardIcon';
import {StockQuoteLink} from './StockQuoteLink';
import { workbenchTools } from '../utils/routes';
import { askAiPrompts, fillAskPrompt } from '../utils/askAiPrompts';
import content from '../../../../packages/chives-terminal/chives_terminal/workbench-content.json';
import {useEffect,useRef,useState} from 'react';
import type {AskExpert} from './askExpert';
import {appPath} from '../appPath';
import './market-board.css';
import './hotspots.css';

type Entry={name:string;code:string;url:string;metric:string;r5?:number|null};
type Board={publishedAt?:string;note:string;rule?:string;sourceNote?:string;url:string;title:string;asOf:string;rows:Entry[];columns:[string,string]};
type Payload={snapshot:{publishedAt:string;boards:Record<string,Board>;retained:string[]}|null;status:{state:string;startedAt?:string;finishedAt?:string;missing?:string[];reason?:string}};
const boardPrompts: Partial<Record<string, {提示词: string}>> = askAiPrompts['热门榜单'];
const headers={'x-chives-kernel-manager':'local'};
const api=appPath('/api/settings/desk/hotspots');
function changeValue(r:Entry){
  return r[content.hotspots.changeField as 'r5'];
}
function percent(change:number|undefined|null){
  return change==null?'暂无数据':(change>0?'+':'')+change.toFixed(2)+'%';
}
function boardFile(id:string,b:Board,retained:boolean){
  const cell=(s:string)=>s.replaceAll('|','｜').replace(/[\r\n]+/g,' ');
  const lines=['# '+b.title,'','数据日期：'+(b.asOf||'未知')+' · 本地采集：'+(b.publishedAt||'未知')+(retained?' · 沿用上期':''),'',b.note,b.sourceNote??'','',
    ['排名',id==='global'?'板块':'股票','代码',...b.columns].join(' | '),'--- | --- | --- | --- | ---',
    ...b.rows.map((r,i)=>[String(i+1),r.name,r.code,r.metric,percent(changeValue(r))].map(cell).join(' | ')),
    '','数据来源：'+b.url];
  return new File([lines.join('\n')+'\n'],b.title+'-'+b.asOf+'.md',{type:'text/markdown'});
}
function Ranking({id,b,retained,onAsk}:{id:string;b:Board;retained:boolean;onAsk:()=>void}){
  const world=id==='global';
  const primaryColor=id==='out'?'mb-down':id==='in'||id==='private'?'mb-up':'';
  return <section className="mb-panel hs-panel"><header><h2>{b.title}</h2><button className="hs-ask" disabled={!b.rows.length||!Object.hasOwn(boardPrompts, id)} onClick={onAsk}>问AI</button></header>
    {!!b.rows.length&&<small>数据日期：{b.asOf||'未知'}{retained?' · 沿用上期':''}</small>}
    <details className="hs-rule"><summary>入榜依据</summary><p>{b.rule??b.note}</p>
      {!!b.rows.length&&<><p>本地采集：{b.publishedAt||'未知'}</p>{b.sourceNote&&<p>{b.sourceNote}</p>}</>}
    </details>
    <table><thead><tr><th scope="col">{world?'板块':'股票'}</th>{b.columns?.map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{b.rows.map(r=>{
      const change=changeValue(r);
      return <tr key={r.code}><td>{world?<><strong>{r.name}</strong><small>{r.code}</small></>:<StockQuoteLink name={r.name} code={r.code}/>}</td>
        <td className={primaryColor}>{r.metric}</td><td className={(change??0)>0?'mb-up':(change??0)<0?'mb-down':''}>{percent(change)}</td></tr>;
    })}{!b.rows.length&&<tr><td colSpan={3} className="hs-empty">尚无本地数据</td></tr>}</tbody></table></section>;
}
export function Hotspots({onAskExpert}:{onAskExpert:AskExpert}){
  function ask(id:string,b:Board){
    if(!data?.snapshot)return;
    const file=boardFile(id,b,data.snapshot.retained.includes(id));
    const template = boardPrompts[id]?.提示词;
    if (template !== undefined) onAskExpert(fillAskPrompt(template, {榜单名: b.title}), file);
  }
  const [data,setData]=useState<Payload|null>(null),[error,setError]=useState(''),[pending,setPending]=useState(false);
  const revision=useRef(0),posting=useRef(false);
  useEffect(()=>{
    const ctrl=new AbortController();let timer:number;
    async function read(){
      const token=revision.current;
      let delay=3000;
      try{const r=await fetch(api,{headers,signal:ctrl.signal,cache:'no-store'});if(!r.ok)throw Error();
        const v:Payload=await r.json();
        if(v.status.state==='running')delay=1000;
        if(!ctrl.signal.aborted&&revision.current===token&&!posting.current){setData(v);setError('');}}
      catch{if(!ctrl.signal.aborted&&revision.current===token)setError('暂时无法读取榜单，正在重试');}
      finally{if(!ctrl.signal.aborted)timer=window.setTimeout(read,delay);}
    }
    void read();return ()=>{ctrl.abort();window.clearTimeout(timer);};
  },[]);
  async function update(){
    if(posting.current||data?.status.state==='running')return;
    posting.current=true;revision.current++;setPending(true);setError('');
    try{const r=await fetch(api,{method:'POST',headers});if(!r.ok)throw Error();
      setData(await r.json());}
    catch{setError('请求失败，请稍后重试。');}
    finally{revision.current++;posting.current=false;setPending(false);}
  }
  const running=pending||data?.status.state==='running';
  return <article className="market-board hotspots"><header className="mb-title"><div><h1 style={{display:'flex',alignItems:'center',gap:8,margin:0}}><BoardIcon board="trends" size={28} />{workbenchTools.trends}</h1></div>
    <div className="hs-actions"><button className={running?'hs-refreshing':undefined} aria-busy={running}
      disabled={running||!data} onClick={update}>{running?'榜单刷新中':'刷新榜单'}</button></div></header>
    {error&&<div role="status">{error}</div>}
    {!error&&data?.status.reason&&<div role="status">{data.status.reason}</div>}
    {data?.snapshot?<div className="mb-grid">{Object.entries(data.snapshot.boards).map(([id,b])=>
      <Ranking key={id} id={id} b={b} retained={data.snapshot!.retained.includes(id)} onAsk={()=>void ask(id,b)}/>)}</div>:
      !error&&<p>{data&&!running?'尚无本地数据':'正在读取本机榜单…'}</p>}</article>;
}
