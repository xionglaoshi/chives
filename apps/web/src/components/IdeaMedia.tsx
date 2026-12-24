import {useEffect,useRef,useState} from 'react';
import {appPath} from '../appPath';

type Segment={kind:string;at:number;until:number;text:string};
type Output={warnings:string[];segments:Segment[]};
function stamp(t:number){
 return String(Math.floor(t/60)).padStart(2,'0')+':'+String(Math.floor(t%60)).padStart(2,'0');
}
function numbers(s:Segment){
 return Array.from(s.text.normalize('NFKC').matchAll(/(\d+(?:\.\d+)?)\s*(倍|%|日|天)/g),m=>String(+m[1]!)+m[2]);
}
export function IdeaMedia({append}:{append:(text:string)=>boolean}){
 const [file,choose]=useState<File>();
 const [src,setSrc]=useState('');
 const [output,show]=useState<Output>();
 const [start,from]=useState(0),[end,to]=useState(600);
 const [previous,remember]=useState<{end:number;tail:string}>();
 const [error,message]=useState('');
 const [busy,wait]=useState(false);
 const [checked,confirm]=useState(false);
 const cache=useRef(new Map<string,Output>());
 const hashes=useRef(new WeakMap<File,string>());
 const ctrl=useRef<AbortController|null>(null);
 const player=useRef<HTMLVideoElement>(null);
 useEffect(()=>{
   if(!file)return;
   const url=URL.createObjectURL(file);setSrc(url);
   return ()=>{URL.revokeObjectURL(url);ctrl.current?.abort();};
 },[file]);
 async function read(){
   if(!file)return;
   message('');show(undefined);confirm(false);
   if(file.size>64*1024*1024){message('单个文件最多 64 MB。');return;}
   if(media&&(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end-start>600)){
     message('每次可读最多 600 秒，请调整起止时间。');return;
   }
   wait(true);
   const job=new AbortController();ctrl.current=job;
   try{
     if(/\.(srt|vtt|txt|md)$/i.test(file.name)){
       if(file.size>512000)throw Error('请分段导入文本。');
       const text=await file.text();
       if(!job.signal.aborted)show({warnings:[],segments:[{kind:'文字',at:0,until:0,text}]});
       return;
     }
     // File names, sizes and modification times can all collide after an edit.
     let fingerprint=hashes.current.get(file);
     if(!fingerprint&&crypto.subtle){
       const bytes=await file.arrayBuffer();
       if(job.signal.aborted)return;
       fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join('.');
       if(job.signal.aborted)return;
       hashes.current.set(file,fingerprint);
     }
     const range=media?start+'-'+end:'0-600';
     const key=fingerprint+'/'+range;
     const cached=cache.current.get(key);
     if(cached){show(cached);return;}
     const res=await fetch(appPath('/api/settings/desk/idea-media')+'?start='+(media?start:0)+'&end='+(media?end:600),
       {method:'POST',headers:{'X-Chives-Kernel-Manager':'local'},body:file,signal:job.signal});
     const data=await res.json();
     if(!res.ok)throw Error(data.error?.message??'未能读取材料');
     if(job.signal.aborted)return;
     if(cache.current.size>=8)cache.current.delete(cache.current.keys().next().value!);
     cache.current.set(key,data);
     show(data);
   }catch(e){message(job.signal.aborted?'读取已取消。':String(e));}
   finally{wait(false);}
 }
 const media=file&&/\.(mov|mp4|m4a|wav|mp3|aiff)$/i.test(file.name);
 const spoken=output?.segments.filter(s=>s.kind==='语音').flatMap(numbers)??[];
 const frame=output?.segments.filter(s=>s.kind==='画面').flatMap(numbers)??[];
 const conflict=spoken.some(a=>frame.some(b=>a.slice(-1)===b.slice(-1)&&a!==b));
 const text=output?.segments.filter(s=>s.text.trim()).map(s=>'['+s.kind+' '+stamp(s.at)+'] '+s.text.trim()).join('\n');
 function insert(advance:boolean){
   if(!checked||!text)return;
   if(!append(text)){
     message('加入后将超过 24,000 字。校对内容已保留，请缩短原文或本段后重试。');
     return;
   }
   message('');show(undefined);confirm(false);
   if(advance){
     const speech=output?.segments.filter(s=>s.kind==='语音').map(s=>s.text.trim()).filter(Boolean).join(' ');
     remember({end,tail:(speech||text).slice(-160)});
     from(end);to(Math.min(end+600,Math.ceil(player.current!.duration)));
   }else remember(undefined);
 }
 return <details className="idea-media"><summary>读入视频、音频、图片或字幕</summary>
 <p>在本机处理，临时副本用后清除。媒体最多 64 MB，每次最多 600 秒。本页暂存最近 8 段识别结果，刷新后清除。仅将核对过的文字加入材料。</p>
 <input aria-label="选择本机材料" type="file" disabled={busy} accept=".mov,.mp4,.m4a,.wav,.mp3,.aiff,.jpg,.jpeg,.png,.webp,.srt,.vtt,.txt,.md" onChange={e=>{confirm(false);
   if(!crypto.subtle)cache.current.clear();
   remember(undefined);from(0);to(600);choose(e.target.files?.[0]);show(undefined);message('');}}/>
 {media&&<><video controls src={src} ref={player} preload="metadata"/>
 <label>开始秒数 <input type="number" min={0} value={start} disabled={busy} onChange={e=>{from(+e.target.value);show(undefined);}}/></label>
 <label>结束秒数 <input type="number" min={0} value={end} disabled={busy} onChange={e=>{to(+e.target.value);show(undefined);}}/></label></>}
 {file?.type.startsWith('image/')&&<img src={src} alt="待核对截图"/>}
 {previous&&start===previous.end&&<aside>
   <b>接续 {stamp(start)} · 上一段结尾</b>
   <p>{previous.tail}</p>
   <small>请连读两段，核对「除非」「但」「不追」等条件。说话人不确定时请在校对框注明。</small>
 </aside>}
 {busy?<button onClick={()=>ctrl.current?.abort()}>正在本机解析 · 取消</button>:<button disabled={!file} onClick={()=>void read()}>本机读取</button>}
 {error&&<p role="alert">{error}</p>}
 {output&&<>
 {output.warnings.map((w,i)=><p key={i}>{w}</p>)}
 {!output.segments.length&&<p>未取得正文，请补充字幕或粘贴文字。</p>}
 {conflict&&<p role="alert">语音和画面中的数字可能冲突，请回听并校对。未确认前不会带入研究。</p>}
 {output.segments.map((s,i)=><div key={i}>
 <button disabled={!media} onClick={()=>{if(player.current){player.current.currentTime=s.at;void player.current.play().catch(()=>message('浏览器无法播放，请用本机播放器核对。'));}}}>{s.kind} · {stamp(s.at)}{s.until>s.at?' – '+stamp(s.until):''}</button>
 <textarea aria-label={'校对'+s.kind} value={s.text} onChange={e=>{confirm(false);show({...output,segments:output.segments.map((v,j)=>i===j?{...v,text:e.target.value}:v)});}}/></div>)}
 {text&&<><label><input type="checkbox" checked={checked} onChange={e=>confirm(e.target.checked)}/> 已核对原意、否定词、数字和单位</label>
 <button disabled={!checked} onClick={()=>insert(false)}>加入原文</button>
 {media&&end<(player.current?.duration??0)&&<button disabled={!checked} onClick={()=>insert(true)}>保存本段到编辑框，暂停在下一段</button>}</>}
 </>}
 </details>;
}
