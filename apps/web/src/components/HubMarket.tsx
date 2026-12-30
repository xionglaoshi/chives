import {hubDays,useAllShare} from './useAllShare';
import {MarkdownDocument} from './MarkdownDocument';
import {HubCompare} from './HubCompare';
import {HubProfile} from './HubProfile';
import {HubDevices} from './HubDevices';
import {HubCost,type UsageReport} from './HubCost';
import {HubHistory,type ReleaseEntry} from './HubHistory';
import {HubPublications} from './HubPublications';
import {HubRecords,type Day} from './HubRecords';
import {useEffect,useMemo,useRef,useState} from 'react';
import {desk,installMarketFund} from './deskApi';
import {botPortraitUrl} from './BotPortraitPicker';
import './HubMarket.css';

type Row={nickname?:string|null;bot_id:string;name:string;portrait:string;offerId:string;pricingVersion:string;title:string;family?:string;strategy:string;summary:string;clones:number;
 source:{id:string;publisherId:string;release:string};metrics:Record<string,number>|null};
type List={cachedAt?:string;stage?:{active:number;day?:string;received:number;verified:number}|null;generation?:string|null;asOf?:string|null;viewer:string;total:number;eligible:number;rows:Row[];titles:Record<string,string>};
type Details={cohort?:{samples:number;average:number;start:string;end:string}|null;release?:string;usage?:UsageReport|null;guide:string;versions:ReleaseEntry[];days:Day[]};
const rules:Record<string,string>={
 year:'按近一年收益率从高到低排名',
 history:'按成立以来的累计净盈利从高到低排名，卡片显示累计收益率',
 quarter:'按近三个月收益率从高到低排名',
 month:'按近30个自然日收益率从高到低排名',
 week:'按近5个交易日收益率从高到低排名',
 day:'按最近一个已结算交易日的收益率从高到低排名',
 limits:'按近5个交易日买入后、清仓前触及涨停的股票数量从多到少排名，同一只股票只计一次',
 defense:'符合收益和持仓条件的 Bot，按近90个交易日的最大回撤从小到大排名',
 income:'按近一年实际到账的现金分红总额从高到低排名',
 alpha:'按近一年相对中证全指全收益的超额收益率从高到低排名',
 steady:'按过去12个完整月份中实现盈利的月数从多到少排名',
 clones:'按成功克隆的用户人数从多到少排名，每位用户只计一次',
 newcomer:'核验记录不足三个月且近5个交易日盈利的 Bot，按这5个交易日的收益率从高到低排名',
};
const labels:Record<string,string>={year:'年度盈利',history:'历史盈利',quarter:'季度盈利',month:'近30日盈利',week:'近5日盈利',day:'当日盈利',limits:'5日涨停数',defense:'近90日回撤',income:'近一年分红总额',alpha:'近一年超额收益',steady:'近12月盈利月数',clones:'克隆人数',newcomer:'新星五日盈利'};
const full=(r:Row)=>r.source.id+'@'+r.source.publisherId;
const pct=(v?:number)=>v==null?'—':(v>0?'+':'')+(v*100).toFixed(2)+'%';
const filters=[['nav','最低净值'],['annual','最低年化 %'],['ytd','今年最低 %'],['mtd','本月最低 %'],['drawdown','最大回撤上限 %'],
 ['year','近一年最低 %'],['quarter','近三月最低 %'],['month','近30天最低 %'],['week','近5个交易日最低 %'],['day','最近交易日最低 %'],['alpha','近一年超额最低 %']] as const;
const value=(r:Row,k:string)=>k==='clones'?r.clones:r.metrics?.[k==='newcomer'?'week':k];
function score(r:Row,k:string){
 const raw=k==='history'?r.metrics?.nav:value(r,k);
 const m=r.metrics;
 const missing=!Number.isFinite(raw);
 // Never feed display-only values into eligibility, filtering or ranking.
 if(missing&&m&&['year','quarter','month','week','newcomer'].includes(k)&&Number.isFinite(m.history))
  return <span>{m.history!.toFixed(2)} 元<small>成立以来</small></span>;
 if(missing&&k==='defense'&&Number.isFinite(m?.drawdown)&&m?.month==null)
  return <span>{(m!.drawdown!*100).toFixed(2)}%<small>成立以来</small></span>;
 const n=missing?0:raw!;
 const formatted=()=>{
 switch(k){
  case 'history':return pct(missing?0:n-1);
  case 'income':return n.toFixed(2)+' 元';
  case 'limits':return n+'只';
  case 'defense':return (n*100).toFixed(2)+'%';
  case 'steady':return n+'个月';
  case 'clones':return n+'人';
  default:return pct(n);
 }
 };
 return missing?<span title="暂无核验数据，0 仅占位，不计入排名">{formatted()}<small>待核验</small></span>:formatted();
}
type Preset={query:string;board:string;group:number;limits:Record<string,string>};
function readSaved<T>(key:string):T[]{
 try{const rows=JSON.parse(localStorage.getItem(key)??'[]');return Array.isArray(rows)?rows:[];}catch{return [];}
}
export function HubMarket({initial,onEnter,groups:baseGroups}:{initial:List;onEnter:(id:string)=>void;groups:readonly {label:string;strategies:Set<string>|null}[]}){
 const benchmarkRef=useAllShare();
 const [advanced,setAdvanced]=useState(false);
 const [deviceRevision,setDeviceRevision]=useState(0);
 const [manage,setManage]=useState(false);
 const [list,setList]=useState(initial),[query,setQuery]=useState(''),[board,setBoard]=useState('year'),[all,setAll]=useState(false);
 const groups=useMemo(()=>[...baseGroups,{label:'复合策略',strategies:new Set([':composite'])},{label:'自定义规则',strategies:new Set([':mechanical'])}],[baseGroups]);
 const [group,setGroup]=useState(0),[limits,setLimits]=useState<Record<string,string>>({});
 const [offset,setOffset]=useState(0),[more,setMore]=useState(initial.rows.length===100);
 const scope='hub/'+initial.viewer+'/';
 const [saved,setSaved]=useState(()=>readSaved<string>(scope+'favorites'));
 const [presets,setPresets]=useState(()=>readSaved<Preset>(scope+'filters'));
 const [onlySaved,setOnlySaved]=useState(false),[loading,setLoading]=useState(false),[retry,setRetry]=useState(0);
 const favorites=onlySaved?saved.join(','):null;
 function persist(key:string,data:unknown){
  try{localStorage.setItem(scope+key,JSON.stringify(data));return true;}
  catch{setMsg('本机未能保存，请检查浏览器存储权限');return false;}
 }
 function favorite(id:string){
  if(!saved.includes(id)&&saved.length>=200){setMsg('本机收藏已满 200 个');return;}
  const next=saved.includes(id)?saved.filter(k=>k!==id):[...saved,id];
  if(persist('favorites',next)){setSaved(next);if(onlySaved)setOffset(0);}
 }
 function saveFilters(){
  const preset={query,board,group,limits};
  const next=[preset,...presets.filter(p=>JSON.stringify(p)!==JSON.stringify(preset))];
  if(persist('filters',next))setPresets(next);
 }
 const [compare,setCompare]=useState<Row[]>([]);
 function refreshPublicationVisibility(){
  setOffset(0);setRetry(x=>x+1);setCompare([]);
 }
 const [focus,setFocus]=useState<Row>(),[detail,setDetail]=useState<Details>(),[msg,setMsg]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{
  let current=true;
  setLoading(true);
  const params=new URLSearchParams({q:query,board:board==='newcomer'?'week':board,offset:String(offset),...limits});
  if(board==='newcomer')params.set('newcomer','1');
  if(favorites!==null)params.set('saved',favorites);
  groups[group]?.strategies?.forEach(id=>params.append('strategy',id));
  const timer=setTimeout(()=>{void desk<List>('fund-hub?'+params).then(x=>{
    if(current&&x){
     if(offset){
      const seen=new Set(list.rows.slice(0,offset).map(row=>row.bot_id));
      if(list.asOf!==x.asOf||list.generation!==x.generation||list.total!==x.total||
        list.eligible!==x.eligible||x.rows.some(row=>seen.has(row.bot_id))){
       setOffset(0);return;
      }
     }
     setMsg('');setMore(offset+x.rows.length<x.total);
     setList(prev=>offset?{...x,rows:[...prev.rows.slice(0,offset),...x.rows]}:x);
    }
  }).catch(()=>{if(current)setMsg('目录读取失败');}).finally(()=>{if(current)setLoading(false);});},200);
  return ()=>{current=false;clearTimeout(timer);};
 },[query,board,offset,group,limits,groups,favorites,retry]);
 useEffect(()=>{
  let current=true;setDetail(undefined);
  if(focus)void desk<Details>('fund-hub?id='+focus.offerId).then(d=>{if(current)setDetail(d);}).catch(()=>{if(current)setMsg('资料读取失败');});
  return ()=>{current=false;};
 },[focus]);
 // Older market snapshots omit periods longer than the life of the fund.
 const periods=['year','quarter','month','week','day'];
 const filtered=list.rows.map(r=>{
  const m=r.metrics;
  if(!m||!Number.isFinite(m.nav))return r;
  const metrics={...m};
  for(const k of periods)if(metrics[k]==null)metrics[k]=m.nav!-1;
  return {...r,metrics};
 }).filter(r=>(!groups[group]?.strategies||groups[group]?.strategies?.has(r.family??r.strategy))&&filters.every(([k])=>{
  if(!limits[k])return true;
  const n=r.metrics?.[k],threshold=Number(limits[k])/(k==='nav'?1:100);
  return n!=null&&(k==='drawdown'?n<=threshold:n>=threshold);
 }));
 const reference=list.eligible===0&&!filtered.some(r=>Number.isFinite(value(r,board)))&&board!=='clones'&&filtered.some(r=>Number.isFinite(r.metrics?.history));
 const key=reference?'history':board;
 const ordered=[...filtered].sort((a,b)=>{
  const x=value(a,key),y=value(b,key);
  const tie=b.clones-a.clones||a.bot_id.localeCompare(b.bot_id);
  if(x==null&&y==null)return (b.metrics?.history??-Infinity)-(a.metrics?.history??-Infinity)||tie;
  if(x==null||y==null)return x==null?1:-1;
  return (key==='defense'?x-y:y-x)||tie;
 });
 const ranked=reference?[]:ordered.filter(r=>value(r,board)!=null);
 async function action(r:Row,mode:'clone'|'zip'|'copy'){
  setBusy(true);setMsg('');
  try{
   if(mode==='copy'){
    await navigator.clipboard.writeText('请从 Chives 官方市场安装 '+full(r)+' 版本 '+r.source.release+'，核验签名并创建独立模拟账户。');setMsg('安装提示词已复制');return;
   }
   const key='hub/'+mode+'/'+r.offerId,requestId=localStorage.getItem(key)||crypto.randomUUID();
   localStorage.setItem(key,requestId);
   const body={requestId,offerId:r.offerId,pricingVersion:r.pricingVersion};
   if(mode==='zip'){
    const {data}=await desk<{data:string}>('fund-hub','POST',body);
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob(data),x=>x.charCodeAt(0))],{type:'application/zip'}));
    a.download=full(r)+'.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
   }else{
    const {id}=await installMarketFund('button',body);onEnter(id);
   }
   localStorage.removeItem(key);
  }catch(e){setMsg(e instanceof Error?e.message:'操作失败');}finally{setBusy(false);}
 }
 function card(r:Row,index?:number){
  const place=index===undefined?undefined:value(r,key)==null?0:index+1;
  const selected=compare.some(item=>item.bot_id===r.bot_id);
  return <article key={r.offerId} className="hub-card">
   <button className="hub-title" onClick={()=>setFocus(r)}>{place!==undefined&&<b className="hub-place" data-place={place} data-gold={place>0&&place<=10}>{place?'第'+place+'名':'未上榜'}</b>}<img src={botPortraitUrl(r.portrait)} alt=""/>
    <span><strong>{r.name}</strong> {r.source.publisherId==='chives'?'官方':r.nickname?.trim()||r.source.publisherId}<small>{full(r)}</small></span>
    {place!==undefined&&<strong className="hub-score"><small>{labels[board]}</small>{score(r,board)}</strong>}</button>
   <div className="hub-stats"><span>基金净值<b>{r.metrics?.nav?.toFixed(4)??'—'}</b></span><span>平均年化<b>{pct(r.metrics?.annual)}</b></span><span>今年累计<b>{pct(r.metrics?.ytd)}</b></span></div>
   <footer><button aria-pressed={saved.includes(r.bot_id)} onClick={()=>favorite(r.bot_id)}>{saved.includes(r.bot_id)?'已收藏':'收藏'}</button><button aria-pressed={selected} disabled={!selected&&compare.length>=4} onClick={()=>setCompare(selected?compare.filter(x=>x.bot_id!==r.bot_id):[...compare,r])}>对比</button><span>{r.clones} 人克隆 · 0 韭菜币</span><button className="hub-primary" disabled={busy} onClick={()=>void action(r,'clone')}>一键克隆</button></footer>
  </article>;
 }
 if(focus)return <section className="hub">
  <div className="hub-tools"><h1>Bot市场</h1><button onClick={()=>setFocus(undefined)}>‹ 全部作品</button></div>
  {card(focus)}<p>{focus.summary}</p>
  <button onClick={()=>void action(focus,'copy')}>复制安装提示词</button> <button onClick={()=>void action(focus,'zip')}>下载 ZIP</button>
  <p role="status">{msg}</p>
  {detail&&<>
   <HubUpgrade key={'upgrade-'+focus.offerId} offerId={focus.offerId}/>
   {focus.metrics?.officialLedger===1&&<p>账户连续业绩包含发行前的模拟交易。已核对账本与历史行情，未独立验证当时的策略信号。</p>}
   <HubRecords key={focus.offerId} days={hubDays(detail.days,benchmarkRef)} release={detail.release}/>
   <h3>同版克隆用户 · 近 20 个交易日</h3>
   {detail.cohort?<p>{detail.cohort.start} 至 {detail.cohort.end} · {detail.cohort.samples} 人 · 平均收益 {(detail.cohort.average*100).toFixed(2)}%</p>:
    <p>暂无足够的完整核验样本</p>}
   <small>至少 3 位授权用户，每人仅计一份连续同版样本，等权平均。此数据不参与排名。</small>
   <HubHistory versions={detail.versions}/>
   <HubCost key={'cost-'+focus.offerId} usage={detail.usage}/>
   <details><summary>策略详解</summary><MarkdownDocument>{detail.guide}</MarkdownDocument></details>
  </>}
 </section>;
 return <section className="hub">
  <div className="hub-tools">
  <h1>Bot市场</h1>
  <button className="hub-primary" onClick={()=>setManage(true)}>发布Bot</button>
  </div>
  {manage&&<PublishDialog close={()=>setManage(false)} refresh={refreshPublicationVisibility}/>}
  {list.cachedAt&&<p role="status">正在显示 {new Date(list.cachedAt).toLocaleString()} 的缓存，克隆时需联网核验。</p>}
  {initial.stage!==undefined&&<p className="hub-stage">{initial.stage?
    <>预发布 · {initial.stage.day??'待结算'} 已收到 {initial.stage.received}/{initial.stage.active} 份官方模拟盘日结，发行策略独立核验通过 {initial.stage.verified} 份。</>:
    '预发布 · 暂时无法读取官方模拟盘同步状态'}</p>}
  <input type="search" placeholder="搜索 Bot、作者或策略" value={query} onChange={e=>{setOffset(0);setQuery(e.target.value);}}/>
  <div className="hub-tabs hub-actions">
   <button aria-pressed={onlySaved} onClick={()=>{setOffset(0);setOnlySaved(!onlySaved);}}>我的收藏 · {saved.length}</button>
   <button onClick={saveFilters}>保存筛选</button>
   {presets.length>0&&<details><summary>已保存 · {presets.length}</summary>
    {presets.map((p,i)=><div key={i}>
     <button onClick={()=>{setOffset(0);setOnlySaved(false);setAll(false);setBoard(p.board);setQuery(p.query);setGroup(p.group);setLimits(p.limits);}}>
      {[p.board==='newcomer'?'新星观察':list.titles[p.board],groups[p.group]?.label,p.query,...filters.map(([k,title])=>p.limits[k]?title+' '+p.limits[k]:'')].filter(Boolean).join(' · ')}
     </button>
     <button onClick={()=>{const next=presets.filter(x=>x!==p);if(persist('filters',next))setPresets(next);}}>删除</button>
    </div>)}</details>}
  </div>
  <div className="hub-tabs hub-types" role="group" aria-label="策略类型">{groups.map((g,i)=><button key={g.label} aria-pressed={i===group} onClick={()=>{setOffset(0);setGroup(i);}}>{g.label}</button>)}</div>
  <details className="hub-limits"><summary>业绩筛选</summary><div>{filters.map(([k,title])=><label key={k}>{title}<input type="number" step="any" value={limits[k]??''} onChange={e=>{setOffset(0);setLimits({...limits,[k]:e.target.value});}}/></label>)}<button onClick={()=>{setOffset(0);setLimits({});}}>重置</button></div></details>
  <div className="hub-tabs hub-boards" role="group" aria-label="市场榜单">{Object.entries({...list.titles,newcomer:'新星观察'}).map(([id,title])=><button key={id} title={rules[id]} aria-pressed={board===id} onClick={()=>{setOffset(0);setBoard(id);setAll(false);}}>{title}</button>)}</div>
  <p role="status">{msg}</p>
  {compare.length>0&&<HubCompare key={JSON.stringify([list.asOf,...compare.map(r=>r.offerId)])} items={compare}
   remove={id=>setCompare(compare.filter(r=>r.bot_id!==id))} clear={()=>setCompare([])}/>}
  {msg==='目录读取失败'?<button onClick={()=>setRetry(retry+1)}>重试读取目录</button>:loading&&!offset?<p>正在读取市场…</p>:<>
  <p className="hub-reference" aria-live="polite">{rules[board]}{periods.includes(board)?'，成立前按零收益计算':''}{reference&&!all?'，暂无符合条件的 Bot，下方仅展示成立以来净盈利参考排名':''}。</p>
  {!ranked.length&&all&&<button onClick={()=>setAll(false)}>返回作品列表</button>}
  {ranked.length>0&&<><div className="hub-grid">{ranked.slice(0,all?undefined:10).map(card)}</div>
   {all&&more&&ranked.length<list.eligible&&<button disabled={loading} onClick={()=>setOffset(list.rows.length)}>继续查看排名 · {ranked.length}/{list.eligible}</button>}
   {(all||Math.max(list.eligible,ranked.length)>10)&&<button onClick={()=>setAll(!all)}>{all?'收起':'查看全部排名'}</button>}</>}
  {!all&&<>
  <div className="hub-grid">{ordered.filter(r=>reference||value(r,board)==null).map(card)}</div>
  {more&&<button disabled={loading} onClick={()=>setOffset(list.rows.length)}>加载更多作品</button>}</>}</>}
  {initial.viewer!=='local_guest'&&<details className="hub-management" onToggle={e=>setAdvanced(e.currentTarget.open)}>
   <summary>账号与审核管理</summary>
   {advanced&&<>
      <HubProfile onSaved={refreshPublicationVisibility}/><HubDevices onRevoked={()=>{
       setDeviceRevision(x=>x+1);refreshPublicationVisibility();
      }}/><HubPublications key={deviceRevision} onVisibilityChange={refreshPublicationVisibility}/>
    </>}
  </details>}
 </section>;
}

type Preview={botId:string;from:string;to:string;ready:boolean;proof:Record<string,string>;
 changes:{field:string;before:unknown;after:unknown;conflict:boolean}[]};
export function HubUpgrade({offerId}:{offerId:string}){
 const [preview,setPreview]=useState<Preview>(),[targets,setTargets]=useState<string[]>([]);
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 async function check(botId?:string,confirm?:Preview['proof']){
  setBusy(true);setMessage('');setPreview(undefined);setTargets([]);
  try{
   const result=await desk<Preview|{targets:string[]}|{draftId:string}>('hub-upgrade','POST',{offerId,botId,confirm});
   if('targets' in result)setTargets(result.targets);
   else if('draftId' in result)setMessage('已提交验证，原策略继续运行。');
   else setPreview(result);
  }catch(e){setMessage(e instanceof Error?e.message:'更新检查失败');}
  finally{setBusy(false);}
 }
 return <section>
  <button disabled={busy} onClick={()=>void check()}>检查本地策略更新</button>
  {targets.length>0&&<p>选择本地副本 {targets.map(id=><button key={id} onClick={()=>void check(id)}>{id}</button>)}</p>}
  {message&&<p role="status">{message}</p>}
  {preview&&<>
   <h3>{preview.botId} · {preview.from} → {preview.to}</h3>
   {preview.changes.map(c=><div key={c.field} style={{overflowWrap:'anywhere'}}>
    <strong>{c.field}{c.conflict?' · 与本地修改冲突，已阻止升级':''}</strong>
    <div>本地 {JSON.stringify(c.before)}</div><div>新版 {JSON.stringify(c.after)}</div>
   </div>)}
   {!preview.changes.length&&<p>没有需要合并的规则。</p>}
   {preview.ready&&<><p>仅提交规则差异，验证通过后方可生效。持仓和交易记录保留。</p>
    <button onClick={()=>void check(preview.botId,preview.proof)}>提交回测验证</button></>}
  </>}
 </section>;
}

type PublishRow={id:string;name:string;release:string;digest:string;ready:boolean};
function PublishDialog({close,refresh}:{close:()=>void;refresh:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [data,setData]=useState<{signedIn:boolean;rows:PublishRow[]}>();
 const [pending,setPending]=useState('');
 const [status,setStatus]=useState<Record<string,string>>({});
 const [error,setError]=useState('');

 useEffect(()=>{
  const el=dialog.current!;
  if(el.showModal)el.showModal();else el.open=true;
  let active=true;
  void desk<{signedIn:boolean;rows:PublishRow[]}>('fund-publish').then(x=>{if(active)setData(x);})
   .catch(e=>{if(active)setError(e.message);});
  return ()=>{active=false;el.close?.();};
 },[]);
 async function submit(row:PublishRow){
  setError('');setPending(row.id);
  try{
   const reply=await desk<{status:string}>('fund-publish','POST',{id:row.id,digest:row.digest});
   if(!['pending','published'].includes(reply.status))throw Error('未收到有效发布回执');
   setStatus(s=>({...s,[row.id]:reply.status==='pending'?'已提交，待审核':'已发布'}));
   refresh();
  }catch(e){setError(e instanceof Error?e.message:'发布未完成');}finally{setPending('');}
 }
 return <dialog className="hub-publish" aria-label="发布Bot" ref={dialog}
  onCancel={e=>{e.preventDefault();if(!pending)close();}}>
  <header><h2>发布Bot</h2><button aria-label="关闭" disabled={!!pending} onClick={close}>×</button></header>
  {!data&&!error&&<p>正在读取自创 Bot…</p>}
  {data&&!data.rows.length&&<div className="hub-empty">
   <p>这台设备上还没有你创建的 Bot</p>
   <a href="#/settings?tab=strategies&create=fund" onClick={close}>创建基金 Bot</a>
  </div>}
  {data&&data.rows.length>0&&<p>{data.signedIn?'选择一个 Bot 送审。通过后，其他人可克隆它的策略和运行规则。':'请先登录有发布权限的市场账号。'}</p>}
  {data?.rows.map(row=><div key={row.id} className="hub-publish-row">
   <div><strong>{row.name}</strong><small>{row.release} · {row.id}</small></div>
   <button className="hub-primary" disabled={!data.signedIn||!row.ready||!!pending||!!status[row.id]} onClick={()=>void submit(row)}>
    {!data.signedIn?'需登录':pending===row.id?'正在提交…':status[row.id]??(row.ready?'发布到Bot市场':'需升级版本')}</button>
  </div>)}
  {error&&<p role="alert">{error}</p>}
 </dialog>;
}
