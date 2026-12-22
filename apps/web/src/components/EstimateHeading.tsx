import {useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {EstimateKind} from './ValuationRange';

export const estimateLabels={value:'AI估算的合理股价',outlook:'后市AI预测'} as const;
type Choice={code:string;name:string;pending:boolean};

export function EstimateHeading({kind,stocks,measure}:{kind:EstimateKind;stocks:Choice[];measure:(code:string,kind:EstimateKind)=>Promise<void>}){
  const label=estimateLabels[kind],titleId=useId();
  const dialog=useRef<HTMLDialogElement>(null),submitting=useRef(false);
  const [selection,setSelection]=useState(''),[sending,setSending]=useState(false);
  const [errors,setErrors]=useState<Record<string,string>>({});
  const available=stocks.filter(s=>!s.pending);
  const eligible=available.filter(s=>selection==='all'||s.code===selection);
  // When part of a batch fails, retry only its unsuccessful submissions.
  const retry=Object.keys(errors).length>0;
  const targets=eligible.filter(s=>!retry||Object.hasOwn(errors,s.code));
  async function submit(){
    if(submitting.current||!targets.length)return;
    submitting.current=true;setSending(true);
    const failures:Record<string,string>={};
    try{
      for(const {code} of targets){
        try{await measure(code,kind);}catch(e){failures[code]=e instanceof Error?e.message:'提交失败，请重试。';}
      }
      setErrors(failures);
      if(!Object.keys(failures).length)dialog.current?.close();
    }finally{submitting.current=false;setSending(false);}
  }
  return <span className="estimate-heading">
    <span>{label}</span>
    <button type="button" aria-label={label+' AI测算'} aria-haspopup="dialog" disabled={sending||!available.length}
      onClick={()=>{setSelection(available[0]?.code??'');setErrors({});dialog.current?.showModal();}}>AI测算</button>
    {createPortal(<dialog ref={dialog} className="estimate-picker" aria-labelledby={titleId}>
      <form onSubmit={e=>{e.preventDefault();void submit();}}>
        <h2 id={titleId}>{label}</h2>
        <p>提交后由总顾问在后台测算。</p>
        <label>选择测算范围
          <select value={selection} disabled={sending} onChange={e=>{setSelection(e.target.value);setErrors({});}}>
            {stocks.map(s=><option key={s.code} value={s.code} disabled={s.pending}>{s.name} · {s.code}{s.pending?'（已在队列）':''}</option>)}
            {stocks.length>1&&<option value="all">当前列表全部可测股票（{available.length} 只）</option>}
          </select>
        </label>
        {retry&&<p role="alert">{Object.entries(errors).map(([code,message])=><span key={code}>{code} · {message}</span>)}</p>}
        <div><button type="button" onClick={()=>dialog.current?.close()}>关闭</button>
          <button type="submit" disabled={sending||!targets.length}>{sending?'提交中…':retry?'重试失败项':'开始测算'}</button></div>
      </form>
    </dialog>,document.body)}
  </span>;
}
