import {useEffect,useRef,useState} from 'react';
import type {AskExpert} from './askExpert';
import {desk} from './deskApi';
import {openCeoTask,openQuestionnaire} from '../appPath';
import {uploadBotFile} from '../api/client';

import type {InterviewQuestion,InterviewAnswers as Answers} from './InterviewForm';
import {PersonalStyleCards,StyleReport,type InterviewCards,type Report} from './StyleReport';
import {botPortraitUrl} from './BotPortraitPicker';
export type Excerpt={name:string;text:string;truncated:boolean};
const labels={philosophy:'投资理念',style:'决策风格',industries:'偏好行业',analogy:'与哪位投资人相似',riskBehavior:'实际风险偏好',evidence:'判断依据'};
type Insight=keyof typeof labels;
type View={
  styleCards?:InterviewCards;
  questions:InterviewQuestion[];
  attributeGaps:{id:string;label:string;status:string;reason:string}[];
  gapRevision:string;
  result:{scope?:string;version:number;answered?:number;styleCards?:InterviewCards;findings?:{id:string;label:string;status:string;value:unknown;reason:string;refs:string[]}[];preferences?:{text:string}[];recent?:{text:string}[];updated:string;grade:number|null;summary:Record<Insight,string>;overview?:string;report?:Report;model:string;answers:Answers;materials:string[]}|null;
};
export async function preview(file:File){
  if(file.size>4*1024*1024)throw Error(file.name+' 超过 4 MB。');
  const encoded=await new Promise<string>((ok,fail)=>{
    const reader=new FileReader();reader.onload=()=>ok(String(reader.result).split(',')[1]??'');
    reader.onerror=()=>fail(Error('无法读取 '+file.name));reader.readAsDataURL(file);
  });
  return desk<Excerpt>('assessment-preview','POST',{name:file.name,base64:encoded});
}
export function StyleAssessment({interviewReturn='settings',ceoPortraitId='man-01',onAskExpert}:{ceoPortraitId?:string;interviewReturn?:'settings'|'workspace';onAskExpert:AskExpert}){
  const [data,set]=useState<View|null>(null),[mode,open]=useState<'supplement'|null>(null);
  const [files,attach]=useState<File[]>([]);
  const baseRevision=useRef<string|null>(null);
  const uploaded=useRef(new WeakMap<File,Awaited<ReturnType<typeof uploadBotFile>>>());
  const [pending,busy]=useState(''),[error,err]=useState('');
  useEffect(()=>{let live=true;const refresh=()=>desk<View>('assessment').then(v=>{if(live)set(v);}).catch(e=>{if(live)err(e.message);});void refresh();window.addEventListener('focus',refresh);return()=>{live=false;window.removeEventListener('focus',refresh);};},[]);
  const archive=useRef<HTMLDialogElement>(null);
  const result=data?.result;
  function beginSupplement(){
    baseRevision.current=result?.updated??null;
    attach([]);err('');open('supplement');
  }
  function select(list:File[]){
    const next=[...files.filter(file=>!list.some(f=>f.name===file.name)),...list];
    if(next.length>8){err('每次最多提交八份文件。');return;}
    const invalid=next.find(file=>!file.size||file.size>4*1024*1024||file.name.length>160);
    if(invalid){err(invalid.name+' 须为非空文件，最多 4 MB，文件名最多 160 字。');return;}
    err('');attach(next);
  }
  async function submit(){
    if(!baseRevision.current||!files.length||pending)return;
    busy('正在将原文件提交给总顾问…');err('');
    try{
      const attachments=[];
      for(const file of files){
        let saved=uploaded.current.get(file);
        if(!saved){saved=await uploadBotFile('advisor',file);uploaded.current.set(file,saved);}
        attachments.push({name:file.name,path:saved.path});
      }
      const {taskId}=await desk<{taskId:string}>('supplement-submit','POST',{revision:baseRevision.current,attachments});
      openCeoTask(taskId);
    }catch(e){err(e instanceof Error?e.message:'提交失败，请重试。');}finally{busy('');}
  }
  async function clarify(){
    if(!data?.attributeGaps?.length||pending)return;
    busy('正在将待核清单提交给总顾问…');err('');
    try{
      const {taskId}=await desk<{taskId:string}>('attribute-gap-chat','POST',{revision:data.gapRevision});
      openCeoTask(taskId,{clarification:true});
    }catch(e){
      err(e instanceof Error?e.message:'提交失败，请重试。');
      try{set(await desk<View>('assessment'));}catch{/* Keep the last visible snapshot for retry. */}
    }finally{busy('');}
  }
  const gaps=data?.attributeGaps&&<section className="profile-gaps" aria-labelledby="profile-gaps-title">
    <div className="profile-gaps__heading">
      <h4 id="profile-gaps-title">我们还不了解 <small>{data.attributeGaps.length} 项</small></h4>
      <button type="button" className="desk-primary" disabled={!data.attributeGaps.length||!!pending}
        onClick={()=>void clarify()}>告诉AI</button>
    </div>
    {data.attributeGaps.length?<ul>{data.attributeGaps.map(row=><li key={row.id}>
      <details><summary>{row.label}<small>{row.status}</small></summary><p>{row.reason}</p></details>
    </li>)}</ul>:<p>当前没有待核实的用户属性。</p>}
  </section>;
  return <div className="style-assessment">
    <section className="desk-assess"><div><strong>用户画像</strong>{!result && <p>由总顾问通过一次访谈了解您的资金安排、投资经历和服务偏好。</p>}</div>
      <div className="style-actions"><button className="desk-primary" disabled={!!pending} onClick={()=>openQuestionnaire(interviewReturn)}>{result?'重新评测':'开始评测'}</button>
      <button className="desk-primary" disabled={!data||!!pending||mode!==null} onClick={beginSupplement}>补充资料</button>
      <button type="button" className="desk-primary" aria-haspopup="dialog" disabled={result?.version!==4}
        onClick={()=>archive.current?.showModal()}>用户档案</button></div></section>
    {error&&<p role="alert">{error}</p>}{pending&&<p role="status">{pending}</p>}
    {mode==='supplement'&&<form className="desk-card" onSubmit={e=>{e.preventDefault();void submit();}}><h3>补充评估资料</h3><fieldset disabled={!!pending}>
      {!result || result.version!==4?<p>请先完成新版问卷，之后可以结合成交记录或持仓报告更新画像。</p>:<>
        <label>选择成交记录、持仓报告或研究笔记<input type="file" multiple accept=".csv,.tsv,.xlsx,.pdf,.docx,.txt,.md,.png,.jpg,.jpeg" onChange={e=>{const list=Array.from(e.target.files??[]);e.target.value='';void select(list);}}/></label>
        <p>支持 CSV、Excel（.xlsx）、文本 PDF、Word（.docx）、文本和图片。最多八份，每份最多 4 MB，扫描页可导出为图片识别。</p>
        {files.map(file=><div key={file.name} className="assessment-upload"><span>{file.name}</span>
          <button type="button" aria-label={'移除 '+file.name} onClick={()=>attach(files.filter(f=>f!==file))}>移除</button></div>)}
        <p>提交后会打开总顾问会话。总顾问会收到原文件和归档委托，逐份说明资料类型、与您的关联及处理结果。</p>
      </>}
      <div className="style-actions">{!result || result.version!==4?<button type="button" onClick={()=>openQuestionnaire(interviewReturn)}>去填问卷</button>:<button className="desk-primary" disabled={!files.length}>提交给总顾问</button>}
      <button type="button" onClick={()=>open(null)}>取消</button></div></fieldset>
    </form>}
    {!mode&&result?.version===4&&<article className="investor-report">
      <header><h3>Bot对您的了解：</h3></header>
      <div className="ir-manager-overview">
        <img src={botPortraitUrl(ceoPortraitId)} alt="总顾问头像" width="64" height="80"/>
        <p>{result.overview}</p>
      </div>
      {gaps}
      {!!result.preferences?.length&&<section><h4>长期服务约定</h4>{result.preferences.map((r,i)=><p key={i}>{r.text}</p>)}</section>}
      {!!result.recent?.length&&<section><h4>访谈时交接的近期事项</h4>{result.recent.map((r,i)=><p key={i}>{r.text}</p>)}</section>}
      {result.styleCards&&<PersonalStyleCards cards={result.styleCards}/>}
    </article>}
    {result?.version===4&&<dialog ref={archive} className="assessment-archive" aria-label="用户档案"
      onClick={event=>{if(event.target===event.currentTarget)event.currentTarget.close();}}>
      <header><h2>用户档案</h2><button type="button" onClick={()=>archive.current?.close()}>关闭</button></header>
      <div className="assessment-archive__body">
        {['待核实','已采纳','沿用原依据'].map(status=>{
          const rows=result.findings?.filter(row=>row.status===status)??[];
          return <section key={status}><h3>{status} · {rows.length} 项</h3>
            {rows.map(row=><article key={row.id}>
              <h4>{row.label}{row.value!==null?' · '+(Array.isArray(row.value)?row.value.join('、'):typeof row.value==='boolean'?(row.value?'是':'否'):String(row.value)):''}</h4>
              <p>{row.reason}</p><small>访谈依据 {row.refs.join('、')}</small>
            </article>)}
          </section>;
        })}
      </div>
    </dialog>}
    {!mode&&result?.version!==4&&gaps}
    {!mode&&result?.report&&result.overview&&<StyleReport onAskExpert={onAskExpert} updated={result.updated} report={result.report} overview={result.overview}/>}
    {!mode&&result?.version===1&&<section><h3>上次评估 · 旧版问卷</h3><p>Chives 研究参考 C{result.grade}。重新评测后可查看风格解读与人物匹配。</p>{Object.entries(labels).map(([k,label])=><p key={k}><strong>{label}</strong>&#x3000;{result.summary[k as Insight]}</p>)}</section>}
    {!mode&&data?.styleCards&&!result?.report?.styleCards&&<article className="investor-report"><PersonalStyleCards cards={data.styleCards}/></article>}
  </div>;
}
