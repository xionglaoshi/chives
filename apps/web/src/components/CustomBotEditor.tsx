import {MarkdownDocument} from './MarkdownDocument';
import {useEffect,useRef,useState} from 'react';
import type {BotPortraitDto,BotSummary} from '@chives/server/protocol';
import {desk} from './deskApi';
import {appPath} from '../appPath';
import {botPortraitUrl} from './BotPortraitPicker';
import './CustomBotEditor.css';

const groups={skills:'技能',tools:'工具',mcp:'MCP 服务',strategies:'策略',permissions:'权限'};
type Group=keyof typeof groups;
type Profile={id:string;name:string;role:string;englishTitle:string;headline:string;persona:string;portrait?:string}&Partial<Record<Group,string[]>>;
type Entry={profile:Profile;version:number;history:Profile[];deletedAt?:number};
type Info={entries:Entry[];catalog:Record<Group,string[]>;permissions:string[]};
const labels:Record<string,string>={userRead:'读取用户资料',memoryWrite:'写入岗位记忆',delegate:'邀请同事协作',proactive:'主动请示及建议',userPR:'向总顾问提交数据变更',routines:'管理定时任务'};
const blank:Profile={id:'',name:'',role:'',englishTitle:'',headline:'',persona:''};
function inheritedProfile(profile: Profile): Profile {
 const next={...profile};
 for(const group of Object.keys(groups) as Group[])delete next[group];
 return next;
}
export function CustomBotEditor({target,close,reload}:{target:BotSummary|'new'|'trash';close:()=>void;reload:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 const [copy,duplicate]=useState(false);
 const editing=typeof target!=='string'&&!copy;
 const [image,picture]=useState<ImageBitmap>(),[zoom,scale]=useState(1),[x,panX]=useState(50),[y,panY]=useState(50);
 const canvas=useRef<HTMLCanvasElement>(null);
 useEffect(()=>()=>image?.close(),[image]);
 useEffect(()=>{
  const ctx=canvas.current?.getContext('2d');
  if(!ctx||!image)return;
  const width=Math.min(image.width,image.height*.8)/zoom,height=width*1.25;
  ctx.clearRect(0,0,320,400);
  ctx.drawImage(image,(image.width-width)*x/100,(image.height-height)*y/100,width,height,0,0,320,400);
 },[image,zoom,x,y]);
 const [info,setInfo]=useState<Info>(),[pictures,setPictures]=useState<BotPortraitDto[]>([]);
 const [p,set]=useState<Profile>(blank),[brief,describe]=useState(''),[step,go]=useState<'basic'|'access'|'review'>('basic');
 const [busy,wait]=useState(false),[error,warn]=useState(''),[overlap,note]=useState('');
 const entry=info?.entries.find(e=>editing&&e.profile.id===target.id);
 const draftKey='chives.bot.draft.'+(editing?target.id:'new');
 useEffect(()=>{
  const dialog=ref.current;dialog?.showModal();
  let live=true;
  desk<Info>('custom-bots').then(data=>{
   if(!live)return;
   const row=data.entries.find(e=>editing&&e.profile.id===target.id);
   if(row){set({...row.profile,...(target!=='new'&&target!=='trash'&&target.portraitId?{portrait:target.portraitId}:{})});describe(row.profile.persona.slice(0,3500))}
   setInfo(data);
  }).catch(e=>warn(e.message));
  fetch(appPath('/api/bot-portraits')).then(r=>r.json()).then(list=>{if(live&&Array.isArray(list))setPictures(list)}).catch(()=>{});
  return ()=>{live=false;dialog?.close()};
 },[target,editing]);
 async function run(fn:()=>Promise<void>){wait(true);warn('');try{await fn()}catch(e){warn(String(e instanceof Error?e.message:e))}finally{wait(false)}}
 function generate(field?:'persona'|'role'|'headline'){
  void run(async()=>{
   const {overlap,...text}=await desk<Pick<Profile,'id'|'name'|'role'|'englishTitle'|'headline'|'persona'>&{overlap:string}>('custom-bots/design','POST',{brief:brief.trim()||p.name,id:p.id,name:p.name});
   set(field?{...p,[field]:text[field]}:{...p,...text});note(overlap);go('review');
  })
 }
 function submit(body:unknown){void run(async()=>{await desk('custom-bots','POST',body);if(target!=='trash')localStorage.removeItem(draftKey);reload();close()})}
 function transition(row:Entry,action:'restore'|'purge'|'trash'){
  if(action!=='restore'&&!window.confirm(action==='trash'?'移入回收站？30 天内可恢复。':'永久删除此岗位配置和历史版本？此操作无法撤销。'))return;
  submit({id:row.profile.id,version:row.version,action});
 }
 const fields={name:'岗位中文名',id:'英文 ID',englishTitle:'英文岗位名',headline:'侧栏简介（10 字内）',role:'职责简介',persona:'职责及个性设定'};
 function input(key:keyof typeof fields){
  const attrs={value:p[key],disabled:editing&&key==='id',onChange:(e:{target:{value:string}})=>set({...p,[key]:e.target.value})};
  return <label key={key}>{fields[key]}{key==='persona'||key==='role'?<textarea {...attrs} rows={key==='persona'?12:4}/>:<input {...attrs} maxLength={key==='headline'?10:key==='name'?24:key==='id'?32:100} placeholder={step==='basic'?'可由模型拟定':''}/>}
   {step==='review'&&(key==='persona'||key==='role'||key==='headline')&&<button onClick={()=>generate(key)}>重新生成此项</button>}</label>
 }
 return <dialog className="custom-editor" ref={ref} aria-label="自定义 Bot" onCancel={e=>{e.preventDefault();if(!busy)close()}}>
  <header><h2>{editing?'编辑岗位':target==='trash'?'回收站':'创建自定义 Bot'}</h2><button disabled={busy} onClick={close}>关闭</button></header>
  {!info&&!error&&<p>正在读取岗位资料…</p>}
  {info&&<fieldset disabled={busy}>
   {target==='trash'?<>
    {!info.entries.some(e=>e.deletedAt)&&<p>回收站为空</p>}
    {info.entries.filter(e=>e.deletedAt).map(e=><p key={e.profile.id}>{e.profile.name} · {new Date(e.deletedAt!+30*86400000).toLocaleDateString()} 前可恢复
     <button onClick={()=>transition(e,'restore')}>恢复为待聘</button><button onClick={()=>transition(e,'purge')}>永久删除</button></p>)}
   </>:<>
    <p>{step==='basic'?(editing?'1 / 3　基本资料':'1 / 2　基本资料'):
      step==='access'?'2 / 3　能力与权限':editing?'3 / 3　检查岗位说明':'2 / 2　检查岗位说明'}</p>
    {step==='basic'&&<>
     {localStorage.getItem(draftKey)&&<button onClick={()=>{const d=JSON.parse(localStorage.getItem(draftKey)!);set(editing?d.p:inheritedProfile(d.p));describe(d.brief)}}>恢复草稿</button>}
     {input('name')}{input('id')}
     <label>岗位职责与个性构想<textarea rows={5} value={brief} onChange={e=>describe(e.target.value)} placeholder="例如，跟踪宏观政策，善于用数据检验市场共识。"/></label>
     <details><summary>选择头像 <img width="40" alt="" src={botPortraitUrl(p.portrait??'man-01')}/></summary>
      <label>上传图片<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>{
       const file=e.target.files?.[0];if(!file)return;
       void run(async()=>{
        if(file.size>10000000||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('请选择 10 MB 以内的 JPG、PNG 或 WebP 图片');
        const bitmap=await createImageBitmap(file);scale(1);panX(50);panY(50);picture(bitmap);
       })
      }}/></label>
      {image&&<div><canvas ref={canvas} width={320} height={400} style={{width:160}}/>
       <label>缩放<input type="range" min={1} max={4} step={.05} value={zoom} onChange={e=>scale(+e.target.value)}/></label>
       <label>水平位置<input type="range" value={x} onChange={e=>panX(+e.target.value)}/></label>
       <label>垂直位置<input type="range" value={y} onChange={e=>panY(+e.target.value)}/></label>
       <button onClick={()=>{const portrait=canvas.current!.toDataURL('image/webp',.82);if(!portrait.startsWith('data:image/webp;')||portrait.length>180000){warn('无法生成头像，请选择其他图片');return}set({...p,portrait});picture(undefined)}}>使用裁剪头像</button></div>}
      {pictures.map(pic=><button key={pic.id} title={pic.name} aria-pressed={pic.id===p.portrait} onClick={()=>set({...p,portrait:pic.id})}><img src={botPortraitUrl(pic.id)} loading="lazy" width="48" alt={pic.name}/></button>)}</details>
     {entry&&<><button onClick={()=>{duplicate(true);set(inheritedProfile({...p,id:'',name:'',role:'',headline:'',persona:'',englishTitle:''}));note('')}}>复制为新岗位</button><details><summary>历史版本（{entry.history.length}）</summary>{entry.history.map((v,i)=><button key={i} onClick={()=>{set(v);go('review')}}>预览第 {i+1} 版</button>)}</details>
      {editing&&target.hired===false&&<button onClick={()=>transition(entry,'trash')}>移入回收站</button>}</>}
    </>}
    {editing&&step==='access'&&<><p>默认继承全局启用的能力。取消继承后，仅开放勾选项。</p>
     {(Object.keys(groups) as Group[]).map(g=>{
      const options=g==='permissions'?info.permissions:info.catalog[g];
      return <details key={g}><summary>{groups[g]} · {p[g]?.length??'继承全部'}</summary>
       <label><input type="checkbox" checked={!p[g]} onChange={()=>{const next={...p};if(next[g])delete next[g];else next[g]=[...options];set(next)}}/>继承全部</label>
       {p[g]&&<><button onClick={()=>set({...p,[g]:[]})}>清空选择</button>{options.map(x=><label key={x}><input type="checkbox" checked={p[g]?.includes(x)??false} onChange={e=>set({...p,[g]:e.target.checked?[...p[g]!,x]:p[g]!.filter(v=>v!==x)})}/>{labels[x]??x}</label>)}</>}
      </details>
     })}</>}
    {step==='review'&&<>{overlap&&<p>{overlap}</p>}{(Object.keys(fields) as (keyof typeof fields)[]).map(input)}
     {entry&&<details><summary>对照当前版本</summary><p>{entry.profile.role}</p><MarkdownDocument>{entry.profile.persona}</MarkdownDocument></details>}</>}
    <footer>
     <button onClick={()=>{localStorage.setItem(draftKey,JSON.stringify({p:editing?p:inheritedProfile(p),brief}));close()}}>保存草稿</button>
     {step!=='basic'&&<button onClick={()=>go(step==='review'&&editing?'access':'basic')}>上一步</button>}
     {editing&&step==='basic'&&<button className="primary" onClick={()=>go('access')}>下一步</button>}
     {(editing?step==='access':step==='basic')&&<>{p.persona&&<button onClick={()=>go('review')}>保留原说明</button>}<button className="primary" disabled={!brief.trim()&&!p.name.trim()} onClick={()=>generate()}>生成岗位说明</button></>}
     {step==='review'&&<button className="primary" onClick={()=>submit({action:'save',profile:editing?p:inheritedProfile(p),version:entry?.version??0,hire:!editing})}>{editing?'保存修改':'创建并聘用'}</button>}
    </footer>
   </>}
  </fieldset>}
  {busy&&<p role="status">正在处理，请稍候…</p>}{error&&<p role="alert">{error}</p>}
 </dialog>
}
