import {useEffect,useState} from 'react';
import {desk} from './deskApi';

export type Strategy={
  id:string;
  botId:string;
  name:string;
  title:string;
  summary:string;
  reviewFocus?:{metrics:Record<string,string>};
  executor?:string;
  mechanical?:{version:string};
  nativeParameters?:Record<string,number>;
  composite?:{version:string};
  diagnostics?:true;
};

const pendingCatalogs=new Map<string,Promise<Strategy[]>>();

export function useStrategyCatalog(enabled=true,source:'strategy-catalog'|'strategy-library'='strategy-catalog'){
  const [rows,setRows]=useState<Strategy[]>();
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!enabled)return;
    let active=true;
    let pending=pendingCatalogs.get(source);
    if(!pending){
      pending=desk<Strategy[]>(source).finally(()=>{pendingCatalogs.delete(source);});
      pendingCatalogs.set(source,pending);
    }
    void pending.then(value=>{if(active)setRows(value);})
      .catch((reason:Error)=>{if(active)setError(reason.message);});
    return ()=>{active=false;};
  },[enabled,source]);
  return {rows:rows??[],loading:enabled&&rows===undefined&&!error,error};
}
