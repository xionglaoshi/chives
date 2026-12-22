import {useState} from 'react';
import {desk} from './deskApi';

type Row={code:string;name:string;qty:number;cost_price:number};
type Preview={added:Row[];skipped:string[]};

export function readHoldings(text:string):Row[]{
 const lines=text.replace(/^\uFEFF/,'').split(/\r\n?|\n/);
 const rows:Row[]=[];
 const codes=new Set<string>();
 for(const [index,line] of lines.entries()){
  if(!line.trim())continue;
  const parts=line.split(line.includes('\t')?'\t':/[,，]/).map(v=>v.trim());
  if(!rows.length&&parts.join('|')==='证券代码|证券简称|数量|成本价')continue;
  const [code='',name='',qty='',price='']=parts;
  if(parts.length!==4||!/^\d{6}(?:\.(SH|SZ|BJ|OF))?$/i.test(code)||!name||
    !/^\d+$/.test(qty)||!Number.isSafeInteger(Number(qty))||Number(qty)<1||
    !/^\d+(?:\.\d+)?$/.test(price)||!(Number(price)>0)||!Number.isFinite(Number(price)))
    throw Error('第 '+(index+1)+' 行有误。请按四列粘贴，保留六位代码，数量填正整数，成本价填正数。');
  if(codes.has(code.toUpperCase()))throw Error('第 '+(index+1)+' 行证券代码重复，请合并后再导入。');
  codes.add(code.toUpperCase());
  rows.push({code:code.toUpperCase(),name,qty:Number(qty),cost_price:Number(price)});
 }
 if(!rows.length||rows.length>100)throw Error('请一次提供 1 至 100 条持仓。');
 return rows;
}

export function HoldingImport({close,done}:{close:()=>void;done:(message:string)=>void}){
 const [input,setInput]=useState(''),[preview,setPreview]=useState<Preview|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function submit(){
  setBusy(true);setError('');
  try{
   if(!preview){
    setPreview(await desk<Preview>('holdings','POST',{action:'preview_additions',rows:readHoldings(input)}));
   }else if(preview.added.length){
    const receipt=await desk<{added:number;skipped:string[]}>('holdings','POST',{action:'confirm_additions',rows:preview.added});
    done('已新增 '+receipt.added+' 只，跳过已有持仓 '+(preview.skipped.length+receipt.skipped.length)+' 只。');
   }
  }catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }
 return <form className="holding-import" onSubmit={e=>{e.preventDefault();void submit();}}>
  <h2>批量导入持仓</h2>
  <p>从表格复制证券代码、证券简称、数量、成本价四列，或用逗号分隔。仅写入私人持仓，已有证券保留原值。</p>
  {!preview?<textarea aria-label="持仓数据" rows={5} disabled={busy} value={input} maxLength={32000}
   spellCheck={false} placeholder="600519,贵州茅台,100,1200.50" onChange={e=>{setInput(e.target.value);setError('');}}/>:
   <div><strong>待新增 {preview.added.length} 只</strong>
    {preview.added.map(row=><p key={row.code}>{row.code} · {row.name} · 数量 {row.qty} · 成本价 {row.cost_price} 元</p>)}
    {!!preview.skipped.length&&<p>跳过已有持仓 {preview.skipped.join('、')}</p>}
   </div>}
  {error&&<p role="alert">{error}</p>}
  <div className="holdings-actions">
   <button type="button" disabled={busy} onClick={close}>取消</button>
   {preview&&<button type="button" disabled={busy} onClick={()=>{setPreview(null);setError('');}}>返回修改</button>}
   <button className="holdings-primary" type="submit" disabled={busy||preview?.added.length===0}>{preview?'确认新增':'预览持仓'}</button>
  </div>
 </form>;
}
