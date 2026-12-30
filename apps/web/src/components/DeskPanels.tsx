import './SettingsPages.css';
import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {desk, type Preferences} from './deskApi';
import {appPath} from '../appPath';
import {restartWorkbench} from '../api/client';
import {ProductVersion} from './ProductVersion';
export type Save=(patch:Partial<Preferences>)=>Promise<void>;
export function Row({title,hint,children}:{title:string;hint?:string|undefined;children:ReactNode}){
 return <div className="desk-row"><div><strong>{title}</strong>{hint&&<p>{hint}</p>}</div>{children}</div>;
}
export function Picker({label,value,choices,onChange,disabled}:{label:string;value:string;choices:string[][];onChange:(s:string)=>void;disabled?:boolean}){
 return <select aria-label={label} value={value} disabled={disabled} onChange={e=>onChange(e.target.value)}>{choices.map(([v,n])=><option key={v} value={v}>{n}</option>)}</select>;
}
export function ProfileCard({p,save,uid}:{p:Preferences;save:Save;uid:string}){
 const [draft,set]=useState({name:p.name,email:p.email,phone:p.phone,avatar:p.avatar});const [msg,notice]=useState('');
 const avatar=async(file?:File)=>{if(!file)return;try{
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>6000000)throw Error('请选择 6 MB 以内的 PNG、JPEG 或 WebP 图片');
  const image=await createImageBitmap(file);const canvas=document.createElement('canvas');canvas.width=100;canvas.height=100;
  const side=Math.min(image.width,image.height);canvas.getContext('2d')!.drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,100,100);image.close();set({...draft,avatar:canvas.toDataURL('image/png')});notice('头像已就绪，保存后生效');
 }catch(e){notice(String(e));}};
 return <><form onSubmit={async e=>{e.preventDefault();try{await save(draft);notice('用户资料已保存');}catch(e){notice(e instanceof Error?e.message:String(e));}}}>
 <div className="desk-profile"><div className="desk-avatar">{draft.avatar?<img alt="用户头像" src={draft.avatar}/>:<span>{draft.name.slice(0,1)||'我'}</span>}</div><div><strong>{draft.name||'本机用户'}</strong><p>昵称和头像会在 Bot 市场公开。邮箱和手机号码仅用于服务器注册和查重。</p><label className="desk-upload" data-init-target="profile">更换头像<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void avatar(e.target.files?.[0])}/></label></div></div>
 <Row title="用户 ID"><output className="public-id">{uid||'暂未获取'}</output></Row>
 {([['name','用户昵称','text'],['email','邮箱','email'],['phone','手机号码','tel']] as const).map(([key,title,type])=><Row key={key} title={title}><input data-init-target="profile" type={type} aria-label={title} maxLength={180} value={draft[key]} onChange={e=>set({...draft,[key]:e.target.value})} placeholder={key==='name'&&uid?'无名老韭菜'+uid.slice(-4):'填写'+title}/></Row>)}
 <div className="desk-actions"><span role="status">{msg}</span><button className="desk-primary">保存资料</button></div></form></>;
}
type History={questions:{content:string;date:string}[];stocks:{code:string;name:string}[];memories:{bot:string;title:string;body:string}[]};
export function UserHistory(){const [h,set]=useState<History|null>(null),[err,error]=useState('');
 useEffect(()=>{void desk<History>('userdata').then(set).catch(e=>error(e.message));},[]);
 if(!h)return <p role="status">{err||'正在读取研究记录…'}</p>;
 const groups:[string,string[]][]=[['Bot 记忆',h.memories.map(m=>m.bot+' · '+m.title+'：'+m.body)],['研究过的股票',h.stocks.map(s=>[s.name,s.code].filter(Boolean).join(' · '))],['问过的问题',h.questions.map(q=>q.content) ]]; return <>{groups.map(([k,v])=><section className="desk-card" key={String(k)}><h3>{k} <small>{v.length}</small></h3>{(v as string[]).length?<ul>{(v as string[]).map((t,i)=><li key={i}>{t}</li>)}</ul>:<p>还没有相关记录。</p>}</section>)}</>;
}
export function DisplayPrefs({p,save}:{p:Preferences;save:Save}){
 const select=(key:keyof Preferences,title:string,hint:string,choices:string[][])=><Row title={title} hint={hint}><Picker label={title} value={String(p[key])} onChange={s=>void save({[key]:s}).catch(()=>{})} choices={choices}/></Row>;
 return <>{select('locale',p.locale==='en-US'?'Language / 语言':'语言','用于设置导航、Bot 回答和时间格式。',[['zh-CN','简体中文'],['en-US','English']])}{select('timezone','显示时区','用于对话时间；交易日仍按北京时间计算。',['Asia/Shanghai','Asia/Hong_Kong','Asia/Tokyo','America/New_York','Europe/London','UTC'].map(s=>[s,s]))}{select('density','样式','调整列表行距。',[['comfortable','舒适'],['compact','紧凑']])}{select('fontSize','字体大小','调整工作台阅读尺寸。',[['small','小'],['standard','标准'],['large','大']])}</>;
}
export function Behavior({p,save,page}:{p:Preferences;save:Save;page:string}){
 const check=(key:keyof Preferences,label:string,hint:string)=><Row title={label} hint={hint}><input aria-label={label} type="checkbox" role="switch" checked={!!p[key]} onChange={e=>void save({[key]:e.target.checked}).catch(()=>{})}/></Row>;
 return page==='chat'?<>{check('showProcess','显示实时思考摘要','显示宿主 Agent 主动提供的过程摘要。部分宿主仅返回最终答复。')}{check('showTools','显示工具调用','在对话中展开本轮工具执行步骤。')}<Row title="任务执行期间的新消息" hint="排队会等本轮结束。优先引导会结束当前轮次，优先处理新要求。"><Picker label="新消息方式" value={p.busyMode} onChange={v=>void save({busyMode:v}).catch(()=>{})} choices={[['queue','顺序排队'],['interrupt','优先引导']]}/></Row></>:<>
 {check('attachmentsRead','向 Bot 提供工作区附件','允许将选中的工作区文件随消息交给 Bot 阅读。')}{check('localFileWrite','本地文件读写权','开启后，Chives 可读写当前系统账号有权访问的文件。关闭后，Bot 的本地文件与命令执行切换为只读，报告保存由下方开关另行控制。')}{check('workspaceWrite','报告保存工具','控制 Chives 的报告保存工具。')}{check('databaseRead','查询本地资料库','控制 Bot 的表格抽样查询工具。')}{check('memoryWrite','写入记忆和用户档案','专岗提交 PR，总顾问经本人确认后修改用户档案。关闭后只允许读取。')}{check('portfolioAccess','访问持仓服务','关闭后下轮任务不再挂载私人持仓 MCP。')}
 {check('thirdPartyMcp','调用第三方连接','关闭后，Bot 的下一轮任务不再挂载数据市场和手动接入的 MCP。')}</>;
}
export function HelpDesk(){
 const [query,search]=useState('');
 const [groups,set]=useState<{title:string;items:{id:string;title:string}[]}[]>([]);
 const [error,fail]=useState(false);
 const url=appPath('/manual.html');
 useEffect(()=>{
   const controller=new AbortController();
   fetch(url,{cache:'no-store',signal:controller.signal}).then(async r=>{
     if(!r.ok)throw Error();
     const doc=new DOMParser().parseFromString(await r.text(),'text/html');
     const result=Array.from(doc.querySelectorAll('section'),section=>({
       title:section.querySelector('h2')?.textContent??'',
       items:Array.from(section.querySelectorAll('article[id]'),article=>({
         id:article.id,title:article.querySelector('h3')?.textContent??''
       }))
     }));
     if(!result.length)throw Error();
     set(result);
   }).catch(()=>{if(!controller.signal.aborted)fail(true);});
   return ()=>controller.abort();
 },[url]);
 const term=query.trim().toLowerCase();
 const visible=groups.map(group=>({...group,items:group.items.filter(item=>
   (group.title+' '+item.title).toLowerCase().includes(term))})).filter(group=>group.items.length);
 return <div className="manual-index">
   <input type="search" aria-label="检索技术文档" placeholder="搜索章节或问题" value={query} onChange={e=>search(e.target.value)}/>
   {term&&!!groups.length&&!visible.length&&<p role="status">没有匹配的章节或问题，试试其他关键词。</p>}
   {error?<p role="alert">无法读取本机说明书，请刷新重试。</p>:visible.map(group=>
   <details open key={group.title}><summary>{group.title}</summary>
     {group.items.map(item=><a key={item.id} href={url+'#'+encodeURIComponent(item.id)} target="_blank" rel="noopener">{item.title}</a>)}
   </details>)}</div>;
}
type BackupKind='user'|'assets';
type ImportReceipt={status:'idle'|'pending'|'restored'|'failed';files?:number;error?:string};

export function Backup(){
 const [selection,choose]=useState<{kind:BackupKind;file:File}|null>(null);
 const [receipt,setReceipt]=useState<ImportReceipt>(),[message,setMessage]=useState('');
 const [busy,setBusy]=useState(false),[restarting,setRestarting]=useState(false);
 const userPicker=useRef<HTMLInputElement>(null),assetPicker=useRef<HTMLInputElement>(null);

 useEffect(()=>{
   let active=true;
   const refresh=async()=>{
     try{const next=await desk<ImportReceipt>('zip-backup');if(active){
       setReceipt(next);
       if(next.status!=='pending')setRestarting(false);
     }}catch{/* The service may be restarting. */}
   };
   void refresh();
   const timer=window.setInterval(()=>void refresh(),2000);
   return()=>{active=false;window.clearInterval(timer);};
 },[]);

 async function restart(){
   setRestarting(true);setMessage('');
   try{await restartWorkbench();}
   catch{setRestarting(false);setMessage('ZIP 已校验并暂存。请完整退出并重新启动 Chives，启动后会应用导入。');}
 }

 async function stage(){
   if(!selection)return;
   setBusy(true);setMessage('');
   try{
     const response=await fetch(appPath('/api/settings/desk/zip-backup?kind='+selection.kind),{
       method:'POST',headers:{'Content-Type':'application/zip','X-Chives-Kernel-Manager':'local'},body:selection.file,
     });
     const result=await response.json();
     if(!response.ok)throw Error(result.error?.message||'导入失败，请检查 ZIP。');
     setReceipt(result);choose(null);
     await restart();
   }catch(error){setMessage(error instanceof Error?error.message:String(error));}
   finally{setBusy(false);}
 }

 const pending=receipt?.status==='pending';
 const chooseFile=(kind:BackupKind,file?:File)=>{
   setMessage('');
   if(file&& !/\.zip$/i.test(file.name)){choose(null);setMessage('请选择 ZIP 备份包。');return;}
   if(file)choose({kind,file});
 };
 return <>
   <details className="transfer-guide"><summary>备份与换机步骤</summary>
 <p>原机先暂停 Bot，检查并同步，确认待传为零。在「备份及导入」下载换机用户数据和数据资产两个 ZIP，另行导出恢复文件。三份文件均需私存。</p>
 <pre>{'python identity.py export "恢复文件.json"'}</pre>
 <p>新机首次启动前，在安装目录依次执行，文件名替换为实际路径。恢复失败请保留原文件和目录，不要跳过换机包校验。</p>
 <pre>{'python install.py build\npython identity.py restore "恢复文件.json" --backup "换机用户数据.zip"'}</pre>
 <p>确认恢复成功后，旧机失去上报权限。仅在新机执行以下命令。</p>
 <pre>{'python install.py link\npython install.py enable'}</pre>
 <p>首次启动后核对导入结果和账本，再导入数据资产 ZIP。检查宿主及写入权限，重新导出恢复文件并离线保存，最后恢复 Bot 运行。</p>
 </details>
   <div className="desk-backup-rows">
     <Row title="换机用户数据" hint="先暂停 Bot 并确认待传为零。保留账本、上报记录、会话和持仓，跳过旧机 Agent 选择、连接凭据目录中的其他文件及临时锁。仍含私人数据，请私存。换机后重新检查授权。">
       <a className="desk-download-link desk-backup-action" href={appPath('/api/settings/desk/zip-backup?kind=user&portable=1')} download>下载换机用户数据 ZIP</a>
     </Row>
     <Row title="备份用户数据" hint="先暂停 Bot 并确认待传为零。ZIP 包含会话、持仓、配置、Bot 账本、记忆和连接凭证，请私存。市场身份恢复文件须单独导出。">
       <a className="desk-download-link desk-backup-action" href={appPath('/api/settings/desk/zip-backup?kind=user')} download>下载用户数据 ZIP</a>
     </Row>
     <Row title="导入用户数据" hint="已用 --backup 迁移并自动导入时无需重复操作。单独恢复身份后可手动导入同一用户的换机 ZIP。本机回退可用完整用户备份。重启时先备份，再替换工作台数据库、同名文件和同名 Bot。请使用最新备份。">
       <input ref={userPicker} hidden type="file" accept=".zip,application/zip" aria-label="选择用户数据 ZIP" onChange={e=>{chooseFile('user',e.currentTarget.files?.[0]);e.currentTarget.value='';}}/>
       <button type="button" className="desk-backup-action" disabled={busy||pending} onClick={()=>userPicker.current?.click()}>选择用户数据 ZIP</button>
     </Row>
     <Row title="备份 Chives 数据资产" hint="下载 ZIP，包含估值、调研资料、Bot 交付件及本地行情和策略资产。">
       <a className="desk-download-link desk-backup-action" href={appPath('/api/settings/desk/zip-backup?kind=assets')} download>下载数据资产 ZIP</a>
     </Row>
     <Row title="导入 Chives 数据资产" hint="选择 Chives 数据资产 ZIP。重启时恢复包内文件，导入前会保留回滚备份。">
       <input ref={assetPicker} hidden type="file" accept=".zip,application/zip" aria-label="选择数据资产 ZIP" onChange={e=>{chooseFile('assets',e.currentTarget.files?.[0]);e.currentTarget.value='';}}/>
       <button type="button" className="desk-backup-action" disabled={busy||pending} onClick={()=>assetPicker.current?.click()}>选择数据资产 ZIP</button>
     </Row>
   </div>
   {selection&&!pending&&<div className="desk-actions">
     <span>{selection.file.name}</span>
     <button type="button" className="desk-primary" disabled={busy} onClick={()=>void stage()}>{busy?'正在校验 ZIP…':'确认导入并重启'}</button>
     <button type="button" disabled={busy} onClick={()=>choose(null)}>取消</button>
   </div>}
   {pending&&<p role="status">{restarting?'已校验 ZIP，正在重启并恢复…':'ZIP 已暂存，等待重启。'}{' '}
     {!restarting&&<button type="button" onClick={()=>void restart()}>重启 Chives</button>}</p>}
   {receipt?.status==='restored'&&<p role="status">上次导入已恢复 {receipt.files} 个文件，导入前备份已保存在本机。</p>}
   {receipt?.status==='failed'&&<p role="alert">上次导入失败。{receipt.error}</p>}
   {message&&<p role="alert">{message}</p>}
 </>;
}

export function Updates(){
 const [busy,wait]=useState(false),[message,show]=useState(''),[problem,fail]=useState('');
 async function check(){
  wait(true);show('');fail('');
  try{
   const info=await desk<{status:string;latest?:string;size?:number;sha256?:string}>('updates');
   if(info.status==='unpublished')show('官方暂未发布安装包。当前工作台可以继续使用。');
   else if(info.status==='current')show('当前版本已达到或高于官方发布版本 '+info.latest+'。');
   else if(info.status==='available'&&info.latest&&info.size&&info.sha256)
    show('发现新版本 '+info.latest+'（'+(info.size/1048576).toFixed(1)+' MiB）。ZIP 用户可用 python update.py --download 下载目录 获取安装包。SHA-256 为 '+info.sha256);
   else if(info.status==='available'&&info.latest)show('GitHub 已发布 '+info.latest+'。请备份后按安装说明更新。');
   else throw Error('无法识别发行清单，请重试。');
  }catch(e){fail((e as Error).message);}
  finally{wait(false);}
 }
 return <ProductVersion installed="local">
  {message&&<p role="status" style={{overflowWrap:'anywhere'}}>{message}</p>}
  {problem&&<p role="alert">{problem}</p>}
  <p>工作台只使用 Chives 的发行文件。更新前请导出用户数据、数据资产和身份恢复文件。</p>
  <p>从 Git 安装的用户可在工作树干净时拉取同一仓库的新版本，重新构建后再启动。ZIP 用户请将新包和独立校验值交给本机 Agent，停止服务后执行安装目录中的 update.py。</p>
  <p>更新会校验文件清单并保留旧源码。遇到本机改动、缺少依赖或版本不匹配时停止更新。</p>
  <div className="desk-actions">
   <a href="https://github.com/xionglaoshi/chives" target="_blank" rel="noreferrer">查看 Chives 仓库</a>
   <button type="button" disabled={busy} onClick={()=>void check()}>{busy?'正在检查…':'检查更新'}</button>
  </div>
 </ProductVersion>;
}
