import {useEffect,useState} from 'react';
import {desk} from './deskApi';

type Reference={dates:string[];index:Map<string,number>;prices:Map<string,number>};
let cache:{until:number;request:Promise<Reference>}|undefined;
function load(){
  if(cache&&cache.until>Date.now())return cache.request;
  const request=desk<{code:string;dates:string[];closes:(number|null)[]}>('market-benchmark').then(({code,dates,closes})=>{
    if(code!=='H00985'||!dates.length||dates.length!==closes.length)throw Error('全收益行情待核验');
    const prices=new Map<string,number>(),index=new Map<string,number>();
    dates.forEach((d,i)=>{
      if(i>0&&dates[i-1]!>=d)throw Error('全收益行情日期异常');
      index.set(d,i);
      const value=closes[i];
      if(value&&value>0&&Number.isFinite(value))prices.set(d,value);
    });
    return {dates,prices,index};
  });
  cache={until:Date.now()+60000,request};
  return request;
}

export function useAllShare(){
  const [value,set]=useState<Reference>();
  useEffect(()=>{
    let mounted=true;
    const update=()=>{void load().then(x=>{if(mounted)set(x);},()=>{cache=undefined;});};
    update();
    const timer=window.setInterval(update,60000);
    return ()=>{mounted=false;window.clearInterval(timer);};
  },[]);
  return value;
}

// Older Hub releases may carry a different embedded index with no identifier.
export function hubDays<T extends {day:string}>(days:readonly T[],ref:Reference|undefined){
  return days.map(row=>{
    const i=ref?.index.get(row.day);
    const previous=i&&ref?.dates[i-1];
    return {...row,benchmark:ref?.prices.get(row.day)??null,
      previousBenchmark:previous?ref?.prices.get(previous)??null:null};
  });
}
