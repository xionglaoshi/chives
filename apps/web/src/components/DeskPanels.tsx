import { helpItems } from '../utils/helpTopics';
import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {desk, type Preferences} from './deskApi';
import {appPath} from '../appPath';
import {ProductVersion} from './ProductVersion';
export type Save=(patch:Partial<Preferences>)=>Promise<void>;
export function Row({title,hint,children}:{title:string;hint?:string|undefined;children:ReactNode}){
 return <div className="desk-row"><div><strong>{title}</strong>{hint&&<p>{hint}</p>}</div>{children}</div>;
}
export function Picker({label,value,choices,onChange}:{label:string;value:string;choices:string[][];onChange:(s:string)=>void}){
 return <select aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>{choices.map(([v,n])=><option key={v} value={v}>{n}</option>)}</select>;
}
export function ProfileCard({p,save}:{p:Preferences;save:Save}){
 const [draft,set]=useState({name:p.name,email:p.email,phone:p.phone,avatar:p.avatar});const [msg,notice]=useState('');
 const avatar=async(file?:File)=>{if(!file)return;try{
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>6000000)throw Error('请选择 6 MB 以内的 PNG、JPEG 或 WebP 图片');
  const image=await createImageBitmap(file);const canvas=document.createElement('canvas');canvas.width=192;canvas.height=192;
  const side=Math.min(image.width,image.height);canvas.getContext('2d')!.drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,192,192);image.close();set({...draft,avatar:canvas.toDataURL('image/png')});notice('头像已就绪，保存后生效');
 }catch(e){notice(String(e));}};
 return <><form onSubmit={async e=>{e.preventDefault();try{await save(draft);notice('用户资料已保存');}catch(e){notice(String(e));}}}>
 <div className="desk-profile"><div className="desk-avatar">{draft.avatar?<img alt="用户头像" src={draft.avatar}/>:<span>{draft.name.slice(0,1)||'我'}</span>}</div><div><strong>{draft.name||'本机用户'}</strong><p>您的个人资料仅用于为您提供服务，未经您的同意，Chives 不会向第三方披露。</p><label className="desk-upload" data-init-target="profile">更换头像<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>void avatar(e.target.files?.[0])}/></label></div></div>
 {([['name','名称','text'],['email','邮箱','email'],['phone','电话','tel']] as const).map(([key,title,type])=><Row key={key} title={title}><input data-init-target="profile" type={type} aria-label={title} maxLength={180} value={draft[key]} onChange={e=>set({...draft,[key]:e.target.value})} placeholder={'填写'+title}/></Row>)}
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
 return page==='chat'?<>{check('showProcess','显示实时思考摘要','显示内核公开返回的推理片段。')}{check('showTools','显示工具调用','在对话中展开本轮工具执行步骤。')}<Row title="任务执行期间的新消息" hint="排队会等本轮结束。优先引导会结束当前轮次，优先处理新要求。"><Picker label="新消息方式" value={p.busyMode} onChange={v=>void save({busyMode:v}).catch(()=>{})} choices={[['queue','顺序排队'],['interrupt','优先引导']]}/></Row></>:<>
 {check('attachmentsRead','向 Bot 提供工作区附件','允许将选中的工作区文件随消息交给 Bot 阅读。')}{check('localFileWrite','本地文件读写权','开启后，Chives 可读写当前系统账号有权访问的文件。关闭后，Bot 的本地文件与命令执行切换为只读，报告保存由下方开关另行控制。')}{check('workspaceWrite','报告保存工具','控制 Chives 的报告保存工具。')}{check('databaseRead','查询本地资料库','控制 Bot 的表格抽样查询工具。')}{check('memoryWrite','写入记忆和用户档案','专岗提交 PR，总经理经本人确认后修改用户档案。关闭后只允许读取。')}{check('portfolioAccess','访问持仓服务','关闭后下轮任务不再挂载私人持仓 MCP。')}
 {check('browserResearch','使用浏览器研究工具','允许 Bot 使用 Chives 的浏览器研究工具访问公开网页并提取内容。')}
 {check('thirdPartyMcp','调用第三方连接','关闭后，Bot 的下一轮任务不再挂载数据市场和手动接入的 MCP。')}</>;
}
export function HelpDesk(){
 const [query,setQuery]=useState('');
 const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 const matches=helpItems.filter(item=>{
   const text=item.join(' ').toLowerCase();
   return terms.every(term=>text.includes(term));
 });
 return <>
   <input className="desk-help-search" type="search" aria-label="搜索技术文档"
     placeholder="搜索本页问题或答案" value={query} onChange={event=>setQuery(event.target.value)}/>
   {matches.map(([question,answer])=><details className="desk-faq" key={question}>
     <summary>{question}</summary><p>{answer}</p>
   </details>)}
   {!matches.length&&<p role="status">没有找到匹配的问题，试试其他关键词。</p>}
 </>;
}
export function Backup(){
 const picker=useRef<HTMLInputElement>(null);
 const [msg,set]=useState(''),[file,choose]=useState<File|null>(null),[busy,wait]=useState(false);
 async function run(restore=false){wait(true);try{if(restore&&file){const b=JSON.parse(await file.text());const result=await desk<{files:number}>('restore','POST',b);set('已恢复 '+result.files+' 个个性化文件，刷新工作台后生效');choose(null);}else{const b=await desk('backup');const a=document.createElement('a');const url=URL.createObjectURL(new Blob([JSON.stringify(b,null,2)],{type:'application/json'}));a.href=url;a.download='Chives-个性化备份-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);set('个性化备份已生成');}}catch(e){set(String(e));}finally{wait(false);}}
 return <>
   <div className="desk-backup-rows">
     <Row title="备份个人配置" hint="包含资料、持仓账本、画像、外观、消息偏好及 Bot 记忆。">
       <button className="desk-backup-action" disabled={busy} onClick={()=>void run()}>下载备份</button>
     </Row>
     <Row title="导入个人配置" hint="覆盖备份中的同名项目。应用前会在本机留存一份当前配置。">
       <input ref={picker} hidden aria-label="选择个性化备份" type="file" accept=".json" onChange={e=>{
         const selected=e.currentTarget.files?.[0];if(selected)choose(selected);
         e.currentTarget.value='';
       }}/>
       <button type="button" className="desk-backup-action" disabled={busy} onClick={()=>picker.current?.click()}>选择文件</button>
     </Row>
     {file&&<button className="desk-primary" disabled={busy} onClick={()=>void run(true)}>确认导入 {file.name}</button>}
     <Row title="研究记录" hint="单独导出会话、任务和交付记录索引。">
       <a className="desk-download-link desk-backup-action" href={appPath('/api/export')} download>导出研究记录</a>
     </Row>
   </div>
   {msg&&<p role="status">{msg}</p>}
 </>;
}
type Job={state?:string;message?:string;finished?:number};
type Report={revision:string;installed:string;count:number;changedRevision:boolean;protected:boolean;summary:string[];job?:Job};
export function Updates({auto,save}:{auto:boolean|undefined;save:Save}){
 const [report,set]=useState<Report>(),[job,setJob]=useState<Job>({}),[pending,wait]=useState(false),[error,say]=useState('');
 useEffect(()=>{let alive=true;const load=async()=>{try{const r=await desk<Report>('updates');if(alive){set(r);setJob(r.job??{});say('');}}catch(e){if(alive)say(e instanceof Error?e.message:String(e));}};
 void load();const id=setInterval(()=>void load(),120000);return()=>{alive=false;clearInterval(id);};},[]);
 useEffect(()=>{if(!auto&&job.state!=='installing')return;let alive=true;const id=setInterval(async()=>{try{const j=await desk<Job>('updates','POST',{action:'status'});if(!alive||!j.state||j.state===job.state&&j.finished===job.finished)return;setJob(j);
 if(j.state==='done'||j.state==='current'){const r=await desk<Report>('updates');if(alive)set(r);}
 }catch{/* The workbench can restart during activation. Keep polling. */}},job.state==='installing'?2500:7000);return()=>{alive=false;clearInterval(id);};},[auto,job.state,job.finished]);
 async function run(){wait(true);say('');try{const r=await desk<Report>('updates','POST',{action:'update'});set(r);setJob(r.job?.state?r.job:{state:r.protected?'protected':'current'});}catch(e){say(e instanceof Error?e.message:String(e));}finally{wait(false);}}
 async function check(){
  wait(true);say('');
  try{const r=await desk<Report>('updates');set(r);setJob(r.job??{});}
  catch(e){say(e instanceof Error?e.message:String(e));}
  finally{wait(false);}
 }
 const status=error||({installing:'正在安装。工作台重启后会自动恢复连接。',done:'上次整库更新已完成。',current:'已完成检查。',protected:'开发改动已保留。',error:job.message??'更新失败，可重试。'}[job.state??'']??'');
 return <ProductVersion installed={report?.installed??''}>
  <Row title="自动更新" hint="发现 GitHub main 更新后自动安装。">
   <input type="checkbox" role="switch" aria-label="自动更新" checked={auto??false} disabled={pending||auto===undefined}
    onChange={async e=>{const enabled=e.target.checked;wait(true);say('');try{await save({autoUpdateOnCheck:enabled});}catch(err){say(String(err));}finally{wait(false);}}}/>
  </Row>
  <div className="desk-update-repository">
   <div className="desk-update-repository-title">
    <strong>GitHub main 差异</strong>
    {report&&<small>仓库提交 {report.revision.slice(0,8)}</small>}
   </div>
   {report?.summary.map((s,i)=><p key={i}>{s}</p>)}
   {!report&&!error&&<p>正在比对本机与仓库…</p>}
  </div>
  <div className="desk-actions">
   <button disabled={pending||job.state==='installing'} onClick={()=>void check()}>检查更新</button>
   <button className="desk-primary" disabled={pending||job.state==='installing'} onClick={()=>void run()}>
    {pending?'处理中…':job.state==='installing'?'正在更新…':'手动更新'}
   </button>
  </div>
  {status&&<p role="status">{status}</p>}
 </ProductVersion>;
}
