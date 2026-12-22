import {useCallback,useLayoutEffect,useRef,useState} from 'react';
import type {MessageAttachmentDto} from '@chives/server/protocol';
import {uploadBotFile} from '../api/client';

export function useFileBatch(){
  const active=useRef<AbortController|null>(null);
  const [uploading,setUploading]=useState(false);
  const cancel=useCallback(()=>{
    active.current?.abort();
    active.current=null;
    setUploading(false);
  },[]);
  useLayoutEffect(()=>()=>{active.current?.abort();active.current=null;},[]);
  const upload=useCallback(async(bot:string,files:readonly File[],
    append:(file:MessageAttachmentDto)=>void,failed:(error:unknown)=>void)=>{
    if(active.current||!files.length)return;
    const batch=active.current=new AbortController();
    setUploading(true);
    try{
      for(const file of files){
        const item=await uploadBotFile(bot,file,batch.signal);
        if(batch.signal.aborted)return;
        append(item);
      }
    }catch(error){
      if(!batch.signal.aborted)failed(error);
    }finally{
      if(active.current===batch){
        active.current=null;
        setUploading(false);
      }
    }
  },[]);
  return {uploading,cancel,upload};
}
