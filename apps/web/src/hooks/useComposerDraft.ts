import {useCallback,useEffect,useRef} from 'react';
import type {Dispatch,SetStateAction} from 'react';

export function useComposerDraft(scope:string|undefined,bot:string|null,route:string,
  setText:Dispatch<SetStateAction<string>>,notice:(text:string)=>void){
  const key=scope&&bot?'chives.draft.'+scope+'.'+bot:null;
  const previousScope=useRef(scope);
  const loaded=useRef<string|null>(null);
  const edit=useRef<{route:string;text:string}|null>(null);
  const save=useCallback((text:string)=>{
    edit.current={route,text};
    if(!key)return;
    try{
      if(text)sessionStorage.setItem(key,text);
      else sessionStorage.removeItem(key);
    }catch{
      notice('浏览器未能保存草稿，刷新前请复制文字。');
    }
  },[key,route,notice]);
  useEffect(()=>{
    if(edit.current?.route!==route)edit.current=null;
    if(!key){loaded.current=null;return;}
    if(previousScope.current&&scope!==previousScope.current){
      // A different profile now owns this port. Never copy the previous text into it.
      edit.current=null;
      setText('');
    }
    previousScope.current=scope;
    const marker=key+'|'+route;
    if(loaded.current===marker)return;
    loaded.current=marker;
    if(edit.current){save(edit.current.text);return;}
    try{
      const draft=sessionStorage.getItem(key);
      if(draft)setText(current=>current||draft);
    }catch{/* The editor still works when storage is disabled. */}
  },[key,route,setText,save]);
  return save;
}
