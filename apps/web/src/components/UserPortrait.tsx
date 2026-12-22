import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { desk } from './deskApi';
import { botPortraitUrl } from './BotPortraitPicker';
import './UserPortrait.css';

type Value = string | number | boolean | string[] | null;
type Choice = {label:string;value:Value};
type Field = {
  key:string; label:string; question:string; value:Value; answered:boolean; verified?:boolean; multi:boolean; options:Choice[]; scale?:Choice[]; legacyScale?:number; groups?:{label:string;values:string[]}[];
  unit?:string;
};
type Portrait = {revision:string;stale?:boolean; fields:Field[]; saved:{comment:{style:string;analogy:string};updated:string}|null};
const same=(a:Value|undefined,b:Value|undefined)=>JSON.stringify(a)===JSON.stringify(b);

function AttributeChoices({field,value,change}:{field:Field;value:Value|undefined;change:(value:Value)=>void}) {
  const [query,setQuery]=useState('');
  const [open,setOpen]=useState(false);
  const selected=Array.isArray(value)?value:[];
  const extras=selected.filter(item=>!field.options.some(option=>option.value===item));
  const options=[...field.options.filter(option=>option.value!==null),
    ...extras.map(item=>({value:item,label:item})),
    ...field.options.filter(option=>option.value===null)];
  function choose(option:Value) {
    if(!field.multi||typeof option!=='string')return change(option);
    if(selected.includes(option))return change(selected.length===1?undefinedChoice(field):selected.filter(item=>item!==option));
    if(option==='未形成固定方法'||option==='视机会而定')return change([option]);
    change([...selected.filter(item=>item!=='未形成固定方法'&&item!=='视机会而定'),option]);
  }
  const scale=field.scale;
  const matching=scale?.findIndex(option=>same(value,option.value))??-1;
  const nearest=typeof value==='number'&&scale?scale.reduce((best,item,index)=>
    typeof item.value==='number'&&Math.abs(item.value-value)<Math.abs(Number(scale[best]?.value)-value)?index:best,0):0;
  const index=value===undefined?0:matching>=0?matching:field.legacyScale??nearest;
  const level=scale?.[index];
  const levelLabel=level?.label;
  const canConfirmCurrent=matching<0&&field.legacyScale===undefined;
  const current=options.find(option=>same(option.value,value))?.label??String(value)+(typeof value==='number'?(field.unit??''):'');
  const visible=options.filter(option=>option.label.toLowerCase().includes(query.trim().toLowerCase()));
  const groups=field.groups?.map(group=>({label:group.label,options:visible.filter(option=>typeof option.value==='string'&&group.values.includes(option.value))}))??[];
  const extraOptions=visible.filter(option=>!groups.some(group=>group.options.includes(option)));
  function checks(group:Choice[]) {
    return group.map(option=><label className="portrait-check" key={option.label}>
      <input type="checkbox" checked={typeof option.value==='string'?selected.includes(option.value):same(value,option.value)}
        onChange={()=>choose(option.value)}/>
      {option.label}
    </label>);
  }
  const selection=selected.length?selected:value===null?['暂不确定或不填写']:Array.isArray(value)?['无']:[];
  return <fieldset className="portrait-field" disabled={field.verified}>
    <legend>{field.question}</legend>
    {field.verified&&<p>已有核实记录，可以在总顾问会话中更正。</p>}
    {scale&&level&&<div className="portrait-range">
      <input type="range" aria-label={field.question} aria-describedby={field.key+'-level'}
        aria-valuetext={levelLabel} min="1" max={scale.length} step="1" value={index+1}
        onChange={event=>change(scale[Number(event.currentTarget.value)-1]!.value)}
        onPointerUp={event=>{if(canConfirmCurrent)change(scale[Number(event.currentTarget.value)-1]!.value);}}
        onKeyDown={event=>{
          if(event.key==='Enter'||event.key===' '){
            event.preventDefault();
            if(canConfirmCurrent)change(level.value);
          }
        }}/>
      <p id={field.key+'-level'}>{value===undefined||matching>=0||field.legacyScale!==undefined?levelLabel:'当前值 · '+current}</p>
    </div>}
    {field.multi&&<div className="portrait-multi" onBlur={event=>{
      if(!event.currentTarget.contains(event.relatedTarget)){setOpen(false);setQuery('');}
    }} onKeyDown={event=>{
      if(event.key==='Escape'){setOpen(false);setQuery('');}
      if(event.key==='Enter'&&event.target===event.currentTarget.querySelector('input'))event.preventDefault();
    }}>
      <div className="portrait-search">
        {selection.map(item=><span className="portrait-tag" key={item}>{item}
          {selected.includes(item)&&<button type="button" aria-label={'移除 '+item} onClick={()=>choose(item)}>×</button>}
        </span>)}
        <input type="search" aria-label={field.label+'搜索选项'} placeholder="搜索并选择"
          aria-expanded={open} aria-controls={field.key+'-options'}
          value={query} onFocus={()=>setOpen(true)} onClick={()=>setOpen(true)}
          onChange={event=>{setQuery(event.target.value);setOpen(true);}}/>
        <button className="portrait-toggle" type="button" aria-label={field.label+'展开选项'} aria-expanded={open}
          onClick={()=>{setOpen(!open);setQuery('');}}>⌄</button>
      </div>
      {open&&<div className="portrait-menu" id={field.key+'-options'}>
        {groups.filter(group=>group.options.length>0).map(group=><section key={group.label}>
          <h4>{group.label}</h4>
          {checks(group.options)}
        </section>)}
        {checks(extraOptions)}
        {!visible.length&&<p>没有匹配项</p>}
      </div>}
    </div>}
  </fieldset>;
}

const undefinedChoice=(field:Field):Value=>field.options.some(option=>Array.isArray(option.value))?[]:null;

export function UserPortrait({ceoPortraitId='man-01',onSaved}:{ceoPortraitId?:string;onSaved?:()=>void}) {
  const [snapshot,setSnapshot]=useState<Portrait>();
  const [values,setValues]=useState<Record<string,Value>>({});
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [saving,setSaving]=useState(false);
  const [writing,setWriting]=useState(false);
  const revision=useRef('');
  const pending=useRef<Record<string,Value>>({});
  const activeWrite=useRef<Promise<void>|null>(null);
  const [reload,setReload]=useState(0);
  function display(data:Portrait) {
    revision.current=data.revision;
    setSnapshot(data);
    setValues(Object.fromEntries(data.fields.filter(field=>field.answered).map(field=>[field.key,field.value])));
  }
  useEffect(()=>{
    let active=true;
    void desk<Portrait>('portrait').then(data=>{if(active)display(data);},err=>{if(active)setError(err.message);});
    return ()=>{active=false;};
  },[reload]);
  const defaults=Object.fromEntries(snapshot?.fields.flatMap(field=>
    !Object.hasOwn(values,field.key)&&field.scale?.[0] ? [[field.key,field.scale[0].value]] : [])??[]);
  const count=Object.keys(values).length+Object.keys(defaults).length;
  const total=snapshot?.fields.length??0;
  function flush():Promise<void> {
    if(activeWrite.current)return activeWrite.current;
    if(!Object.keys(pending.current).length)return Promise.resolve();
    setWriting(true);
    const write=async()=>{
      while(Object.keys(pending.current).length){
        const changes=pending.current;
        pending.current={};
        try{
          const saved=await desk<Portrait>('portrait','PATCH',{revision:revision.current,values:changes},true);
          revision.current=saved.revision;
          setSnapshot(saved);
        }catch(err){
          pending.current={...changes,...pending.current};
          throw err;
        }
      }
    };
    activeWrite.current=write().finally(()=>{
      activeWrite.current=null;
      setWriting(false);
    });
    return activeWrite.current;
  }
  function change(key:string,value:Value) {
    setError('');setNotice('');
    setValues(current=>({...current,[key]:value}));
    pending.current[key]=value;
    void flush().then(()=>setNotice('选项已自动保存。'),err=>setError(err instanceof Error?err.message:'自动保存失败，请点击「保存」重试。'));
  }
  async function save(event:FormEvent) {
    event.preventDefault();
    if(!snapshot||saving)return;
    setSaving(true);setError('');setNotice('');
    pending.current={...defaults,...pending.current};
    let synced=false;
    try{
      await flush();
      synced=true;
      const saved=await desk<Portrait>('portrait','POST',{revision:revision.current,values:{}});
      display(saved);
      setNotice(saved.saved?'用户画像和总顾问点评已更新。':'当前进度已保存，选择属性后可生成点评。');
      if(saved.saved)onSaved?.();
    }catch(err){setError((synced?'选项已保存到本机。':'')+(err instanceof Error?err.message:'保存失败，请重试。'));}
    finally{setSaving(false);}
  }
  return <form className="user-portrait" onSubmit={event=>void save(event)}>
    <section className="portrait-comment">
      <h3>总顾问点评</h3>
      {snapshot?.saved&&snapshot.stale&&<p role="status">以下点评基于之前的画像。选项已更新，点击「保存」可重新生成点评。</p>}
      <div>
        <img src={botPortraitUrl(ceoPortraitId)} alt=""/>
        <div>{snapshot?.saved?<><p>{snapshot.saved.comment.style}</p><p>{snapshot.saved.comment.analogy}</p></>:
          <p>{snapshot?'改动会自动保存。点击「保存」会一并保存默认档，并更新总顾问点评。':'正在读取用户画像…'}</p>}</div>
      </div>
    </section>
    {!snapshot&&error&&<p role="alert">{error}</p>}
    {!snapshot&&error&&<button type="button" onClick={()=>{setError('');setReload(n=>n+1);}}>重试</button>}
    {snapshot&&<><fieldset className="portrait-fields" disabled={saving}>
      <legend>属性参数</legend>
      {snapshot.fields.map(field=><AttributeChoices key={field.key} field={field} value={values[field.key]}
        change={value=>change(field.key,value)}/>)}
    </fieldset>
    <div className="portrait-save">
      <span role="status">{writing?'正在保存选项…':saving?'总顾问正在更新点评…':(notice?notice+' ':'')+'已选 '+count+' / '+total+' 项'}</span>
      {error&&<span role="alert">{error}</span>}
      <button type="submit" disabled={saving}>保存</button>
    </div></>}
  </form>;
}
