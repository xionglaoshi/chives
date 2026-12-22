import {appPath} from '../appPath';

export type Preferences = {
 name:string;avatar:string;email:string;phone:string;locale:string;timezone:string;density:string;fontSize:string;
 showProcess:boolean;showTools:boolean;busyMode:string;attachmentsRead:boolean;workspaceWrite:boolean;databaseRead:boolean;memoryWrite:boolean;portfolioAccess:boolean;autoUpdateOnCheck:boolean;
 localFileWrite:boolean;browserResearch:boolean;thirdPartyMcp:boolean;unifiedBotLayout:boolean;
};
export async function desk<T>(section:string,method='GET',body?:unknown,keepalive=false):Promise<T>{
 const res=await fetch(appPath('/api/settings/desk/'+section),{method,...(keepalive?{keepalive}:{}),headers:{'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const value=await res.json().catch(()=>{
  throw Error(method==='GET'?'未收到有效的服务器响应，请刷新重试。':'未收到操作结果，请刷新确认是否已生效。');
 });
 if(!res.ok)throw Error(value?.error?.message??'操作失败，请重试。');
 return value as T;
}
export function applyDesk(p:Preferences){
 const el=document.documentElement;
 for(const k of ['fontSize','density','timezone','locale','busyMode','showTools','showProcess'] as const)el.dataset[k]=String(p[k]);
 el.lang=p.locale;
}

export async function installMarketFund(source:'advisor'|'button',body:Record<string,unknown>){
 const endpoint=source==='advisor'?'fund-market?source=advisor':'fund-market';
 let request=body;
 for(;;){
  try{return await desk<{id:string}>(endpoint,'POST',request);}
  catch(error){
   if(!(error instanceof Error)||error.message!=='基金 Bot 中文名已被占用，请换一个名称')throw error;
   const name=window.prompt('本地已有同名 Bot。请输入3～10 个汉字作为新名称，原账户不受影响。')?.trim().normalize();
   if(name===undefined)throw Error('已取消安装');
   if(!/^\p{Script=Han}{3,10}$/u.test(name))throw Error('本地名称须为3～10 个汉字');
   request={...body,name};
  }
 }
}
