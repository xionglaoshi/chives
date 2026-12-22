import {useEffect,useMemo,useState} from 'react';
import {appPath} from '../appPath';

type SearchModule=typeof import('./securitySearch');
type Directory={search:SearchModule['searchSecurities']; rows:ReturnType<SearchModule['indexSecurities']>};
let pending:Promise<Directory>|undefined;

function loadDirectory(){
 pending??=Promise.all([import('./securitySearch'),fetch(appPath('/holdings-securities.json')).then(async response=>{
  if(!response.ok)throw Error('证券名录加载失败');
  return await response.json() as Record<string,string>;
 })]).then(([module,entries])=>({search:module.searchSecurities,rows:module.indexSecurities(entries)}))
 .catch(error=>{pending=undefined;throw error;});
 return pending;
}

export function useSecuritySearch(enabled:boolean,query:string,exchangeOnly=false){
 const [directory,setDirectory]=useState<Directory|null>(null);
 const [failed,setFailed]=useState(false);
 useEffect(()=>{
  if(!enabled)return;
  let live=true;
  setFailed(false);
  void loadDirectory().then(result=>{if(live)setDirectory(result);}).catch(()=>{if(live)setFailed(true);});
  return ()=>{live=false;};
 },[enabled]);
 const results=useMemo(()=>enabled&&directory?directory.search(directory.rows,query,{exchangeOnly}):{matches:[],exact:null},
  [enabled,query,exchangeOnly,directory]);
 return {...results,loading:enabled&&!directory&&!failed,failed};
}
