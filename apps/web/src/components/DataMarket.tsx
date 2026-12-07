import {useEffect, useRef, useState} from 'react';
import {appPath} from '../appPath';
import {CapabilitiesDesk, type McpConnection} from './CapabilitiesDesk';
import {desk} from './deskApi';
import marketJson from '../../../../config/market-public.json?raw';
import './DataMarket.css';

type Provider={id:string;publisher:string;name:string;website:string;description:string;access:'oauth'|'key'|'free';regions:string[];docs:string};
type Connection = McpConnection & {marketAccess: boolean};
type FreeSource={name:string;website:string;text:string;logos?:string[]};
type Catalog={providers:Provider[];connections:Connection[];approvedOnly:boolean;freeSources:FreeSource[]};
const marketDefaults=JSON.parse(marketJson) as Pick<Catalog,'providers'|'freeSources'>;
const bundled:Catalog={...marketDefaults,connections:[],approvedOnly:true};
const marketRegions=[['CN','中国大陆'],['HK','香港'],['US','美国'],['global','全球']] as const;
const regions=[['all','全部'],...marketRegions] as const;
function marketPriority(provider: Provider) {
  const index=marketRegions.findIndex(([id])=>provider.regions.includes(id));
  return index<0?marketRegions.length:index;
}
const mainlandFirst: Record<string,number>={'eastmoney-miaoxiang':0,wind:1};
const accessLabel={oauth:'供应商登录',key:'API 密钥',free:'免密钥'};
const stateKey='chives.market.login';
const loginErrorKey='chives.market.login-error';
const errorText=(e:unknown)=>e instanceof Error?e.message:'接入失败，请重试。';

// Complete the vendor redirect before mounting the application or loading external content.
export async function finishMarketLogin(){
  const raw=sessionStorage.getItem('chives.market.callback');
  if(!raw)return;
  sessionStorage.removeItem('chives.market.callback');
  let callback:{state:string;code:string|null;error:boolean};
  try{callback=JSON.parse(raw);if(!callback||typeof callback.state!=='string')throw Error();}
  catch{sessionStorage.setItem(loginErrorKey,'登录回调已失效，请重新接入。');return;}
  const {state,code,error}=callback;
  const expected=sessionStorage.getItem(stateKey);
  if(expected!==state){sessionStorage.setItem(loginErrorKey,'登录会话不匹配，请重新接入。');return;}
  sessionStorage.removeItem(stateKey);
  let message='供应商登录已取消，可重新接入。';
  if(code&&!error){
    try{await desk('data-market','POST',{action:'finish',state,code});return;}
    catch(e){message=errorText(e);}
  }
  sessionStorage.setItem(loginErrorKey,message);
}

function PublisherMark(){
  return <svg className="data-market__mark" viewBox="0 0 20 20" width="14" height="14" role="img" aria-label="供应商官方连接">
    <path d="m10 1.7 2.2 1.1 2.4.2 1.3 2 1.8 1.6-.1 2.4.6 2.4-1.5 1.9-.8 2.3-2.3.7-2 1.4-2.3-.7-2.4.1-1.5-1.9-2-1.4-.1-2.4-1-2.2 1.2-2.1.3-2.4 2.1-1.2L7.6 3Z" fill="none" stroke="currentColor" strokeLinejoin="round"/>
    <path d="m6.8 9.7 2.1 2.1 4-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>;
}

function SourceLogo({file}:{file?:string}){
  const [failed,setFailed]=useState(false);
  return <span className="data-market__source-logo" aria-hidden="true">
    {file&&!failed
      ? <img src={appPath('/free-source-logos/'+file)} alt="" loading="lazy" onError={()=>setFailed(true)}/>
      : <span className="data-market__logo-placeholder">◇</span>}
  </span>;
}

export function DataMarket(){
  const [catalog,setCatalog]=useState<Catalog>(bundled),[region,setRegion]=useState('all'),[search,setSearch]=useState('');
  const [selected,setSelected]=useState<Provider>(),[manual,setManual]=useState(false),[key,setKey]=useState('');
  const [busy,setBusy]=useState(false),[loginError,setLoginError]=useState(()=>sessionStorage.getItem(loginErrorKey)??''),[error,setError]=useState('');
  const [manage,setManage]=useState<Connection>();
  const [editConnection,setEditConnection]=useState<Connection>();
  const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLElement|null>(null);
  const [connected,setConnected]=useState(false);
  const [loadError,setLoadError]=useState('');
  async function reload(){
    try{
      const data=await desk<Pick<Catalog,'connections'|'approvedOnly'>>('data-market');
      if(!Array.isArray(data?.connections)||!data.connections.every(c=>c&&typeof c.id==='string'&&Array.isArray(c.tools))){
        throw Error('连接状态暂时不可用');
      }
      setCatalog({...bundled,approvedOnly:data.approvedOnly!==false,connections:data.connections});
      setConnected(true);setLoadError('');
    }catch(e){
      setConnected(false);setLoadError(errorText(e));
    }
  }
  useEffect(()=>{sessionStorage.removeItem(loginErrorKey);void reload();},[]);
  useEffect(()=>{if(selected||manage)dialog.current?.showModal();},[selected,manage]);
  const close=()=>{dialog.current?.close();setSelected(undefined);setManage(undefined);setKey('');setError('');trigger.current?.focus();};
  function choose(p:Provider,c?:Connection){
    trigger.current=document.activeElement as HTMLElement;setLoginError('');setError('');setKey('');setSelected(p);setManage(c);
    if(!c&&p.access!=='key')void connect(p);
  }
  async function connect(p:Provider){
    setBusy(true);setError('');
    try{
      if(p.access==='oauth'){
        const login=await desk<{state:string;url:string}>('data-market','POST',{action:'login',provider:p.id,callback:new URL(appPath('/provider-callback.html'),location.origin).href});
        sessionStorage.setItem(stateKey,login.state);location.assign(login.url);return;
      }
      await desk('data-market','POST',{action:'connect',provider:p.id,...(p.access==='key'?{key}:{})});
      close();await reload();
    }catch(e){setError(errorText(e));}finally{setBusy(false);}
  }
  async function change(c:Connection,action:'delete'|'toggle'|'test'){
    setBusy(true);setError('');
    try{
      await desk('capabilities','POST',{action,id:c.id,revision:c.revision,enabled:!c.enabled});
      close();
      if(action!=='test')await reload();
    }catch(e){setError(errorText(e));}finally{setBusy(false);}
  }
  const [confirmRemove,setConfirmRemove]=useState(false);
  useEffect(()=>setConfirmRemove(false),[manage]);
  const list=catalog.providers;
  const filtered=list.filter(p=>(region==='all'||p.regions.includes(region))&&[p.id,p.name,p.publisher,p.description].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const pinMainland = region==='all'||region==='CN';
  const mainlandRank = (p:Provider) => pinMainland ? (mainlandFirst[p.id]??2) : 0;
  filtered.sort((a,b)=>marketPriority(a)-marketPriority(b)||mainlandRank(a)-mainlandRank(b));
  const connectionFor=(p:Provider)=>catalog.connections.find(c=>c.provider===p.id||(p.id==='alpha-vantage'&&c.source==='alphavantage'));
  const otherConnections=catalog.connections.filter(c=>!list.some(p=>connectionFor(p)?.id===c.id));
  return <section className="data-market" aria-labelledby="market-title"><div className="data-market__body">
    <header className="data-market__header"><div><h1 id="market-title">数据市场</h1><p>为 Bot 接入研究所需的数据。</p></div>
      <button className="data-market__primary" disabled={!connected||catalog.approvedOnly} title={catalog?.approvedOnly?'当前部署仅允许目录内供应商':undefined}
        onClick={()=>{setLoginError('');setEditConnection(undefined);setManual(true);}}>＋ 手动接入</button></header>
    {loginError&&<p className="data-market__notice" role="alert">{loginError}</p>}
    {loadError&&<p role="status" className="data-market__notice">连接状态暂未加载。{loadError} <button onClick={()=>void reload()}>重试</button></p>}
      <section aria-labelledby="provider-title"><div className="data-market__heading"><h2 id="provider-title">可接入的第三方数据供应商（付费） <small>{list.length}</small></h2>
        <input type="search" aria-label="搜索供应商" placeholder="搜索供应商" value={search} onChange={e=>setSearch(e.target.value)}/></div>
        <div className="data-market__filters" aria-label="按市场筛选">{regions.map(([id,label])=><button key={id} aria-pressed={region===id} onClick={()=>setRegion(id)}>{label} <small>{id==='all'?list.length:list.filter(p=>p.regions.includes(id)).length}</small></button>)}</div>
        <div className="data-market__grid">{filtered.map(p=>{
          const c=connectionFor(p);
          return <article key={p.id} className="data-market__card">
            <img src={appPath('/providers/'+p.id+'.png')} loading="lazy" alt="" width="36" height="36"/>
            <div><h3><a className="data-market__source-title" href={p.website} target="_blank" rel="noopener noreferrer">{p.name}</a> <PublisherMark/></h3><p>{p.description}</p><small>来自 {p.publisher} · {accessLabel[p.access]}</small></div>
            <button disabled={busy||!connected} className={'data-market__add'+(c?' is-added':'')} aria-label={(c?'管理 ':'接入 ')+p.publisher}
              title={c?(c.enabled?'已接入 · 管理连接':'已停用 · 管理连接'):'接入 '+p.publisher} onClick={()=>choose(p,c)}>{c?'✓':'+'}</button>
          </article>;})}</div>
        {!filtered.length&&<p>没有符合条件的供应商。</p>}
        {!!otherConnections.length&&<div className="data-market__custom"><h3>其他第三方连接</h3>{otherConnections.map(c=><button key={c.id} onClick={()=>{trigger.current=document.activeElement as HTMLElement;setError('');setManage(c);}}>{c.name} · {c.enabled?'已启用':'已停用'}</button>)}</div>}
      </section>
      <section className="data-market__free" aria-labelledby="free-sources-title">
        <h2 id="free-sources-title">Chives已接入的免费数据来源 <small>{catalog.freeSources.length}</small></h2>
        <dl>{catalog.freeSources.map(source=><div key={source.name}>
          <dt>
            <span className="data-market__source-logos">
              {source.logos?.length ? source.logos.map(file=><SourceLogo key={file} file={file}/>) : <SourceLogo/>}
            </span>
            <a className="data-market__source-title" href={source.website} target="_blank" rel="noopener noreferrer">{source.name}</a>
          </dt>
          <dd>{source.text}</dd>
        </div>)}</dl>
      </section>
    {manual&&<CapabilitiesDesk {...(editConnection?{connection:editConnection}:{})} manual={saved=>{setManual(false);if(saved)void reload();}}/>}
    {(selected||manage)&&<dialog className="data-market__dialog" ref={dialog} aria-labelledby="provider-dialog-title" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
      <button className="data-market__close" aria-label="关闭" disabled={busy} onClick={close}>×</button>
      {selected&&<img src={appPath('/providers/'+selected.id+'.png')} alt="" width="40" height="40"/>}
      <h2 id="provider-dialog-title">{selected?.name??manage?.name}</h2>
      {selected&&<p>{selected.description}</p>}
      {manage?<><p>{manage.enabled?'已启用':'已停用'} · {manage.tools.length} 个工具</p>
        <div className="data-market__actions">
          <button disabled={busy} onClick={()=>void change(manage,'test')}>测试连接</button>
          {!selected&&manage.source!=='market'&&<button disabled={busy} onClick={()=>{setEditConnection(manage);close();setManual(true);}}>编辑连接</button>}
          {selected&&<button disabled={busy} onClick={()=>setManage(undefined)}>{selected.access==='oauth'?'重新登录':selected.access==='key'?'更换密钥':'重新连接'}</button>}
          <button disabled={busy} onClick={()=>void change(manage,'toggle')}>{manage.enabled?'停用':'启用'}</button>
          <button disabled={busy} onClick={()=>confirmRemove?void change(manage,'delete'):setConfirmRemove(true)}>{confirmRemove?'确认移除':'移除连接'}</button></div></>:
        selected&&<form onSubmit={e=>{e.preventDefault();if(!busy)void connect(selected);}}>
          {selected.access==='key'?<label>{selected.id==='tushare'?'Tushare Token 或 MCP 地址':'供应商 API 密钥'}<input type="password" autoComplete="new-password" required autoFocus value={key} onChange={e=>setKey(e.target.value)}/></label>:
            <p>{selected.access==='oauth'?'使用供应商账号授权，完成后会自动返回这里。':'该接口免费开放，可直接接入。'}</p>}
          {selected.id==='hithink-finance'&&<p>验证会用此密钥检索一次公开证券代码。</p>}
          {selected.id==='llmquant-data'&&<p>验证会启动官方连接器，并查询一条免积分的公开 13F 记录。</p>}
          <p>接入后，工作台 Bot 可按您的供应商权限查询数据。</p>
          <div className="data-market__actions"><a href={selected.docs} target="_blank" rel="noreferrer">供应商说明 ↗</a><button className="data-market__primary" disabled={busy}>
          {busy?'连接中…':selected.access==='oauth'?'前往供应商登录':'验证并接入'}</button></div></form>}
      {error&&<p role="alert" className="data-market__notice">{error}</p>}
    </dialog>}
  </div></section>;
}
