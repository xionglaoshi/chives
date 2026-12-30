import {IdeaPortal} from './IdeaPortal';
import {IdeaMedia} from './IdeaMedia';
import {IdeaTrial} from './IdeaTrial';
import {useEffect,useRef,useState} from 'react';
import {desk} from './deskApi';
import './IdeaDesk.css';

type Source={title:string;text:string;published?:string|undefined;url?:string|undefined};
type Claim={withdrawn?:boolean;proposal?:import('./IdeaTrial').Rule|null;quote:string;occurrence:number;role:string;kind:string;interpretation:string;questions:string[];start:number;end:number;paragraph:number};
type Draft={parents?:{id:string;revision:number;index:number}[];missing?:string[];setup?:import('./IdeaTrial').Setup;id:string;revision:number;source:Source;claims:Claim[];origin:string};
type Item={id:string;revision:number;title:string};
const request=<T,>(action:string,data:object={})=>desk<T>('ideas','POST',{action,...data});
const blank={title:'',text:''};

function Correction({claim,busy,save}:{claim:Claim;busy:boolean;save:(c:Claim)=>void}){
 const [value,edit]=useState(claim);
 return <details><summary>校对原话与解释</summary>
 <textarea aria-label="引用原句" value={value.quote} onChange={e=>edit({...value,quote:e.target.value})}/>
 <label>第 <input type="number" style={{width:82}} min={1} value={value.occurrence} onChange={e=>edit({...value,occurrence:+e.target.value})}/> 次出现</label>
 <select aria-label="说话人" value={value.role} onChange={e=>edit({...value,role:e.target.value})}>{['作者','转述','反例','不确定'].map(t=><option key={t}>{t}</option>)}</select>
 <select aria-label="观点类型" value={value.kind} onChange={e=>edit({...value,kind:e.target.value})}>{['选股','交易','预测','定性','风控'].map(t=><option key={t}>{t}</option>)}</select>
 <textarea aria-label="我的解释" value={value.interpretation} onChange={e=>edit({...value,interpretation:e.target.value})}/>
 <button disabled={busy} onClick={()=>save({...value,proposal:null})}>保存为新版本</button></details>;
}

export function IdeaDesk(){
 const [legacy,toggle]=useState(()=>['origin','fork','text'].some(k=>sessionStorage.getItem('chives.idea.'+k)));
 return legacy?<LegacyDesk back={()=>toggle(false)}/>:<IdeaPortal legacy={item=>{
   if(item)sessionStorage.setItem('chives.idea.origin',JSON.stringify(item));toggle(true);
 }}/>;
}
function LegacyDesk({back}:{back:()=>void}){
 const [items,list]=useState<Item[]>([]);
 const [draft,set]=useState<Draft>();
 const [other,compare]=useState<Draft>();
 const [source,edit]=useState<Source>(blank);
 const [busy,wait]=useState('');
 const [error,notice]=useState('');
 const editor=useRef<HTMLTextAreaElement>(null);
 const seq=useRef(0);
 const dirty=draft?source.title!==draft.source.title||source.text!==draft.source.text||source.published!==draft.source.published||source.url!==draft.source.url:!!(source.title||source.text);
 useEffect(()=>{
   const origin=sessionStorage.getItem('chives.idea.origin');
   if(origin){
     sessionStorage.removeItem('chives.idea.origin');
     try{const {id,revision}=JSON.parse(origin);void perform('read',{id,revision});return;}catch{notice('请从最近验证打开。');}
   }
   const text=sessionStorage.getItem('chives.idea.text');
   if(text){edit({...blank,text});sessionStorage.removeItem('chives.idea.text');}
   const fork=sessionStorage.getItem('chives.idea.fork');
   if(fork){sessionStorage.removeItem('chives.idea.fork');void perform('read',{id:fork});return;}
   const n=seq.current;
   void request<{items:Item[]}>('list').then(r=>{if(seq.current===n)list(r.items);}).catch(e=>{if(seq.current===n)notice(String(e));});
   return ()=>{seq.current++;};
 },[]);
 function apply(d?:Draft){compare(undefined);set(d);edit(d?.source??blank);}
 async function perform(action:string,data:object){
   const n=++seq.current;
   wait(action);notice('');
   try{
     const result=await request<Draft>(action,data);
     if(n!==seq.current)return;
     apply(action==='cancel'?undefined:result);
     const r=await request<{items:Item[]}>('list');
     if(n===seq.current)list(r.items);
   }catch(e){if(n===seq.current)notice(String(e));}
   finally{if(n===seq.current)wait('');}
 }
 function open(id?:string){
   if(dirty&&!confirm('放弃未保存的修改？'))return;
   if(id)void perform('read',{id});else{seq.current++;apply();notice('');}
 }
 const key={id:draft?.id,revision:draft?.revision};
 return <section className="idea-desk"><div>
  <header><h1>验证想法</h1><button disabled={!!busy} onClick={()=>{if(!dirty||confirm("放弃未保存的修改？"))back();}}>返回验证历史</button></header>
  <p>把听到的炒股方法写下来，看看哪些条件可以验证。</p>
  {error&&<p role="alert">{error}</p>}
  <div className="idea-grid">
   <article><h2>你想验证哪句话？</h2>
   {!draft?.parents&&<>
   {!busy&&<IdeaMedia key={draft?.id??'new'} append={text=>{
     // Only deduplicate a complete contiguous import. A repeated line (including
     // a negation) in a different subtitle cue must stay with its own context.
     const duplicate=('\n'+source.text+'\n').includes('\n'+text+'\n');
     const next=duplicate?source.text:[source.text,text].filter(Boolean).join('\n');
     if(next.length>24000)return false;
     notice(duplicate?'这一整段已在原文中，未重复加入。':'');
     edit({...source,text:next});
     return true;
   }}/>}
   <input aria-label="研究标题" maxLength={120} disabled={!!busy} placeholder="给研究起个名字（选填）" value={source.title} onChange={e=>edit({...source,title:e.target.value})}/>
   <textarea aria-label="材料原文" ref={editor} disabled={!!busy} maxLength={24000} value={source.text} placeholder="粘贴帖子原文、字幕或自己的选股想法…" onChange={e=>edit({...source,text:e.target.value})}/>
   <details><summary>来源与发布时间（选填）</summary>
   <p>来源仅供本机核对。登录受限或只有标题时，请粘贴正文或导入本机视频、字幕和截图。</p>
   <input type="url" aria-label="原始链接" placeholder="https://" value={source.url??''} onChange={e=>edit({...source,url:e.target.value||undefined})}/>
   <button disabled={!!busy||!source.url} onClick={async()=>{
     wait('article');notice('');
     try{
       const item=await request<{url:string;text:string}>('article',{url:source.url});
       edit(v=>({...v,url:item.url,text:[v.text,item.text].filter(Boolean).join('\n')}));
     }catch(e){notice(String(e));}finally{wait('');}
   }}>匿名读取公开正文</button>
   <label>原文发布于（北京时间）<input type="datetime-local" value={source.published?.slice(0,16)??''} onChange={e=>edit({...source,published:e.target.value?e.target.value+':00+08:00':undefined})}/></label></details>
   <small>保存仅写入本机。点「交给总顾问」会将全文发送给当前宿主，可能消耗额度。请先移除私人信息。</small>
   </>}
   {draft?.parents&&<><h3>固定组合 · 两条均需满足</h3>
     {draft.parents.map((r,i)=><button key={i} disabled={!!busy} className="idea-item" onClick={()=>void perform('read',{id:r.id,revision:r.revision})}>{i?'筛选':'基础'} · 查看第 {r.revision} 版原文</button>)}
     <textarea readOnly ref={editor} value={source.text} aria-label="组合原文"/></>}
   <footer>
    {draft&&<button disabled={!!busy&&busy!=='extract'} onClick={()=>{if(confirm('停止解析并删除本研究的所有草稿版本？'))void perform('cancel',key);}}>删除研究</button>}
    {dirty?<button className="idea-primary" disabled={!!busy||!source.text.trim()} onClick={()=>void perform(draft?'correct':'import',{...(draft?key:{}),source:{...source,title:source.title.trim()||source.text.trim().slice(0,24)}})}>保存材料</button>:
    draft&&!draft.claims.length&&<button className="idea-primary" disabled={!!busy} onClick={()=>void perform('extract',{...key,allowHost:true})}>{busy==='extract'?'正在解析…':'交给总顾问'}</button>}
   </footer></article>
   <article><h2>{draft?'观点核对 · 第 '+draft.revision+' 版':'最近验证'}</h2>
    {!draft&&!items.length&&<p>保存第一份材料后，可随时在这里继续。</p>}
    {!draft&&items.map(item=><button className="idea-item" disabled={!!busy} key={item.id} onClick={()=>open(item.id)}>{item.title} · v{item.revision}</button>)}
    {draft&&dirty&&<p>{source.text.trim()===draft.source.text?'仅修改材料信息，保存后保留已提取和校对的观点。':'原文有变动，请保存后重新解析。旧版研究仍会保留。'}</p>}
    {draft&&!dirty&&!draft.claims.length&&<p>材料已保存。交给总顾问后，可逐句查看原意、解释与缺少的条件。</p>}
    {!dirty&&draft?.claims.map((c,i)=><div key={draft.id+draft.revision+":"+i} className="idea-claim">
     <small>{c.withdrawn?'含撤回声明 · 仅供核对 · ':''}{c.kind} · {c.role} · 第 {c.paragraph} 段</small>
     <button className="idea-item" onClick={()=>{editor.current?.focus();editor.current?.setSelectionRange(c.start,c.end);}}>{c.quote}</button>
     <b>{draft.origin}</b><p>{c.interpretation}</p>
     {!draft.parents&&<Correction claim={c} busy={!!busy} save={value=>{
       const claims=draft.claims.map((old,j)=>{
         const {quote,occurrence,role,kind,interpretation,questions,proposal}=i===j?value:old;
         return {quote,occurrence,role,kind,interpretation,questions,proposal};
       });
       void perform('revise',{...key,claims});
     }}/>}
     {c.questions.map((q,j)=><p key={j}>待确认 · {q}</p>)}
    </div>)}
    {draft&&<select aria-label="查看材料版本" disabled={!!busy||dirty} value={draft.revision} onChange={e=>void perform('read',{id:draft.id,revision:+e.target.value})}>
     {Array.from({length:items.find(it=>it.id===draft.id)?.revision??draft.revision},(_,i)=><option key={i} value={i+1}>第 {i+1} 版</option>)}
    </select>}
    {draft&&!dirty&&!draft.parents&&<details key={draft.id+draft.revision}><summary>对照另一份材料或旧版</summary>
     <select aria-label="对照材料" disabled={!!busy||dirty} defaultValue="" onChange={async e=>{
       const n=++seq.current;compare(undefined);
       const [id,revision]=e.target.value.split(':');
       try{const value=id?await request<Draft>('read',{id,revision:Number(revision)}):undefined;if(n===seq.current)compare(value);}catch(e){if(n===seq.current)notice(String(e));}
     }}><option value="">请选择对照材料</option>{items.flatMap(v=>Array.from({length:v.revision},(_,j)=>
       <option key={v.id+j} value={v.id+':'+(j+1)}>{v.title} · v{j+1}</option>))}</select>
     {other&&<>
      <p>对照材料与当前材料分别保存。没有提及旧规则时不推定撤回，请核对原句的时间和适用条件。</p>
      {other.claims.map((a,i)=>{
        const matches=draft.claims.filter(b=>b.kind===a.kind&&b.role===a.role);
        const state=matches.some(b=>a.quote===b.quote)?'原句保留':!matches.length?'本次未涉及':
          matches.some(b=>/不再|撤回|取消|作废/.test(b.quote))?'可能撤回，需核对':'同类表述有变化，请核对是否矛盾';
        return <p key={i}><b>{state}</b>&#x3000;{a.quote}</p>;
      })}
      {draft.claims.filter(b=>!other.claims.some(a=>a.quote===b.quote)).map((c,i)=><p key={i}><b>新增表述</b>&#x3000;{c.quote}</p>)}
      <button onClick={()=>void perform('read',{id:other.id,revision:other.revision})}>单独查看对照版本</button>
     </>}
    </details>}
    {draft&&<button disabled={!!busy} onClick={()=>open()}>返回研究列表</button>}
   </article>
  </div>
  {draft&&!dirty&&<IdeaTrial pinned={!!draft.parents} partner={!busy&&other&&!other.parents&&!draft.missing?.length&&!other.missing?.length?other:null}
    combine={(index,filter,rule)=>void perform('combine',{base:{...key,index},filter:{id:other?.id,revision:other?.revision,index:filter},rule})} missing={draft.missing??[]} setup={draft.setup} key={draft.id+draft.revision} id={draft.id} revision={draft.revision} claims={draft.claims}/>}
 </div></section>;
}
