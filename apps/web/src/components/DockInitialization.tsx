import {useEffect,useState} from 'react';
import {desk} from './deskApi';

const steps = [
  ['model','连接 Agent'],
  ['portrait','填写用户画像'],
  ['profile','填写用户基本信息'],
  ['holdings','添加持仓股票'],
  ['watchlist','添加关注股票'],
  ['weixin','连接微信'],
] as const;

export type InitializationStep = typeof steps[number][0];
type Status = Record<InitializationStep,boolean>;

export function useInitialization() {
  const [status,setStatus]=useState<Status|null>(null);
  const preview=new URLSearchParams(window.location.search).get('preview')==='initialization';
  useEffect(()=>{
    let active=true, timer:number;
    const refresh=async()=>{
      try {
        const next=await desk<Status>(preview?'initialization?preview=1':'initialization');
        if(active)setStatus(next);
      } catch { /* The next poll can recover once the service is available. */ }
      finally {if(active)timer=window.setTimeout(refresh,10000);}
    };
    void refresh();
    return ()=>{active=false;window.clearTimeout(timer);};
  },[preview]);
  return {
    steps:status?steps.filter(([id])=>!status[id]):[],
    portraitSaved() {
      setStatus(current=>current?{...current,portrait:true}:current);
    },
  };
}
