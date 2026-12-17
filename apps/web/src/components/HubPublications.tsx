import {useEffect,useState} from 'react';
import {desk} from './deskApi';

type Work={can_restore?:boolean;conflict?:{requestId:string;local:string;release:string;slot:string};activity?:{day:string|null;sealed:boolean;received:boolean;verified:boolean;prelaunch:boolean;fills:number;positions:number|null}|null;
 localReview?:{date:string;complete:boolean};share_usage:boolean;ledger_here:boolean;ledger_public:boolean;can_share:boolean;id:string;slug:string;name:string;digest:string;private_version:string;version:string|null;
 release_id:string|null;requested_auto:boolean|null;auto_publish:boolean;official:boolean;already_issued:boolean};
type Review={bot_id:string;slug:string;handle:string;digest:string;version:string;valid:boolean;package:unknown};
type Library={nextReview?:string;samples?:{request_id:string;version:string;slug:string;handle:string;enabled:boolean;local:boolean}[];owner:string;mine:Work[];reviews:Review[]};
type Command={slug?:string;enabled?:boolean;requestId?:string;local?:string;action:'restore-private'|'sample-consent'|'resolve-private'|'usage-consent'|'ledger-consent'|'submit'|'approve'|'unlist'|'cancel-review';botId:string;digest?:string;auto?:boolean;releaseId?:string|null};

export function HubPublications({onVisibilityChange}:{onVisibilityChange?:()=>void}){
 const [pages,setPages]=useState<string[]>(['']);
 const after=pages.at(-1)??'';
 function reviewPage(next:string[]){
  confirm(undefined);notify('');setLibrary(undefined);setPages(next);
 }
 const [library,setLibrary]=useState<Library>(),[revision,refresh]=useState(0),[pending,confirm]=useState<{label:string;command:Command}>();
 const [message,notify]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{
  let current=true;
  void desk<Library>('fund-publications'+(after?'?reviewAfter='+encodeURIComponent(after):'')).then(x=>{if(current)setLibrary(x);})
   .catch(()=>{if(current)notify('无法读取发行状态，请刷新重试');});
  return ()=>{current=false;};
 },[revision,after]);
 function reload(){confirm(undefined);setLibrary(undefined);refresh(x=>x+1);}
 async function execute(){
  if(!pending||busy)return;
  setBusy(true);
  try{
   const cmd=pending.command;
   await desk('fund-publications','POST',cmd.action==='sample-consent'?
    {action:cmd.action,requestId:cmd.requestId,enabled:cmd.enabled}:cmd);
   if(['ledger-consent','usage-consent','sample-consent','unlist','approve'].includes(cmd.action))onVisibilityChange?.();
   notify(cmd.action==='restore-private'?'已恢复私仓策略，独立空仓账户已创建。':pending.command.action==='resolve-private'?'已加入同步队列，待服务器确认':pending.command.action==='submit'?'已送审，审核通过后公开':'操作已完成');
  }catch{notify('未确认操作结果，请核对刷新后的发行状态');}
  finally{setBusy(false);reload();}
 }
 function button(label:string,subject:string,command:Command){
  return <button disabled={busy} onClick={()=>{notify('');confirm({label:subject+' · '+label,command});}}>{label}</button>;
 }
 return <section className="hub-publications">
  <h2>我的发行</h2>
  <p>私有同步只备份到本人仓库。送审会向审核员提供策略包，通过后其他用户可免费克隆、下载和修改。公开模拟盘明细需另行授权。</p>
  <button disabled={busy} onClick={()=>{notify('');reload();}}>刷新发行状态</button>
  <p role="status">{message}</p>
  {pending&&<section tabIndex={-1} ref={node=>{node?.focus();}} role="dialog" aria-label="确认发行操作" className="hub-card">
   <strong>{pending.label}</strong>
   <p>{pending.command.action==='sample-consent'?(pending.command.enabled?
     '授权上传此克隆账户的历史及后续模拟账本，包括每日持仓、成交、费用和盘前校验信息。不上传私有策略或对话。仅汇总授权后核验完整的同版收益，满三人才展示，不公开个人明细。撤销后删除服务端样本。':
     '退出将删除此安装实例的统计样本，重新加入后从头累计。'):
     pending.command.action==='restore-private'?'取回本人最新策略，创建独立的 100 万元空仓账户。不会复制原持仓、交易、业绩或账本授权。若作品已有绑定账本，新账户无法接续上榜。同名或同 ID 将停止恢复。':
     pending.command.action==='resolve-private'?'将当前本机策略作为云端最新版本的后续版本提交。云端历史与本机策略均保留。若已开启自动送审，新版本也将送审。':
     pending.command.action==='usage-consent'?(pending.command.enabled?
     '公开近30个完整自然日的模型调用次数、已计量 Token、共享行情请求和策略扫描次数。不会上传账单、预算、模型名称或单条调用记录。':
     '停止同步并隐藏该作品的用量摘要。') :
     pending.command.action==='ledger-consent'?(pending.command.enabled?
     '首次授权将绑定此模拟账户。撤销后仅原账户能重新授权，换机恢复策略不会转移账本。将从本机上传此模拟账户全部历史及后续结算。作品公开后展示核验过的净值、持仓、成交、费用、调仓和分红，参与排名。同步生效版本的回测对照摘要，仅匹配公开策略时展示，不计入排名。开盘前只发送固定长度的随机摘要，成交后核对该笔的信号日、预算和行情时刻。不会上传真实账户、聊天、选股或未成交计划。':
     '停止接收此作品的结算，隐藏市场业绩和持仓明细。服务器保留已接收的历史用于核对。'):
     pending.command.action==='submit'?(pending.command.auto?'本次审核通过后，后续变更会随每周同步自动送审。':'仅提交这一个版本，后续修改保留在私仓。'):
    pending.command.action==='unlist'?'全部发行版本将下架，并停止送审和账本同步。已安装的副本及私有历史保留。再次发行需同步新版本。':
    pending.command.action==='approve'?'确认已检查完整策略包。批准后该版本立即开放下载。':'取消待审版本并停止自动送审，已公开版本继续保留。'}</p>
   <button className="hub-primary" disabled={busy} onClick={()=>void execute()}>确认操作</button>
   <button disabled={busy} onClick={()=>confirm(undefined)}>取消</button>
  </section>}
  {library&&!library.mine.length&&<p>暂无已同步的自创作品</p>}
  {library?.mine.map(w=>{
   const id=w.slug+'@'+library.owner,subject=id+' '+w.private_version;
   return <article key={w.id} className="hub-card">
    <strong>{w.name} · {id}</strong>
    <p>私有版本 {w.private_version} · {w.version?'公开版本 '+w.version:'未上架'} · {w.auto_publish?'每周自动送审':'手动送审'}</p>
    {w.can_restore&&button('恢复到本机',subject,{action:'restore-private',botId:w.id,slug:w.slug,digest:w.digest})}
    {w.conflict&&<div>
     <p>私仓版本冲突 · {w.conflict.slot} 待同步</p>
     <p>本机 {w.conflict.release} · {w.conflict.local.slice(0,8)}，云端 {w.private_version} · {w.digest.slice(0,8)}</p>
     {button('以本机策略追加新版本',id,{action:'resolve-private',botId:w.id,slug:w.slug,digest:w.digest,local:w.conflict.local,requestId:w.conflict.requestId})}
    </div>}
    <p>模拟账本 · {w.ledger_here?'已授权本机':w.ledger_public?'已授权其他设备或账户':'未授权'}</p>
    {w.ledger_public&&w.activity?.day&&<div>
     <p>{w.activity.day} · {w.activity.sealed?'盘前已留证':'缺盘前留证'} · {w.activity.received?
      w.activity.verified?w.activity.prelaunch?'首发前已核对':'日结已核验':'日结待核验':'未收到日结'}</p>
     {w.ledger_here&&<p>{w.localReview?.date===w.activity.day?
       w.localReview.complete?'本机考察完成':'本机考察数据不完整':'未查到当日本机考察记录'}</p>}
     {w.activity.received&&<p>{w.activity.fills?'成交 '+w.activity.fills+' 笔':'无成交'} · {w.activity.positions?'持仓 '+w.activity.positions+' 只':'空仓'}</p>}
    </div>}
    {w.can_share&&!w.ledger_public&&button('授权同步模拟账本',id,{action:'ledger-consent',botId:w.id,slug:w.slug,enabled:true})}
    {w.ledger_here&&!w.share_usage&&button('公开运行用量',id,{action:'usage-consent',botId:w.id,enabled:true})}
    {w.share_usage&&button('停止公开用量',id,{action:'usage-consent',botId:w.id,enabled:false})}
    {w.ledger_public&&button('撤销账本授权',id,{action:'ledger-consent',botId:w.id,slug:w.slug,enabled:false})}
    {w.requested_auto!==null&&<p>审核中 · {w.requested_auto?'已申请每周自动送审':'仅本次'}</p>}
    {!w.official&&w.digest&&!w.already_issued&&w.requested_auto===null&&<>
     {button('仅送审此版',subject,{action:'submit',botId:w.id,digest:w.digest,auto:false})}
     {button('送审并开启每周自动送审',subject,{action:'submit',botId:w.id,digest:w.digest,auto:true})}
    </>}
    {(w.requested_auto!==null||w.auto_publish)&&button('撤销送审授权',subject,{action:'cancel-review',botId:w.id})}
    {w.release_id&&button('下架全部版本',id+' '+w.version,{action:'unlist',botId:w.id,releaseId:w.release_id})}
   </article>;
  })}
  {!!library?.samples?.length&&<><h2>克隆样本授权</h2>
   {library.samples.map(s=>{
    const label=s.slug+'@'+s.handle+' · '+s.version;
    return <article key={s.request_id} className="hub-card">
     <strong>{label}</strong>
     <p>{s.enabled?(s.local?'已授权本机':'已授权其他设备'):'未参与'} · 不影响本地策略</p>
     {button(s.enabled?'退出同版统计':'参与同版统计',label,{action:'sample-consent',botId:s.request_id,requestId:s.request_id,enabled:!s.enabled})}
    </article>;
   })}</>}
   {library&&(library.reviews.length>0||pages.length>1)&&<><h2>待审核发行 · 第 {pages.length} 页</h2>
   {!library.reviews.length&&<p>本页已无待审核作品。</p>}
   {pages.length>1&&<button disabled={busy} onClick={()=>reviewPage(pages.slice(0,-1))}>上一页待审作品</button>}
   {library.nextReview&&<button disabled={busy} onClick={()=>reviewPage([...pages,library.nextReview!])}>下一页待审作品</button>}
   {library.reviews.map(r=><article key={r.bot_id} className="hub-card">
    <strong>{r.slug}@{r.handle} · {r.version}</strong>
    <details><summary>检查发行包</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(r.package,null,2)}</pre></details>
    {r.valid?button('批准发行',r.slug+'@'+r.handle+' '+r.version,{action:'approve',botId:r.bot_id,digest:r.digest}):'格式或摘要不符，禁止批准'}
   </article>)}</>}
 </section>;
}
