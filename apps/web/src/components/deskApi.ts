import {appPath} from '../appPath';

export type Preferences = {
 name:string;avatar:string;email:string;phone:string;locale:string;timezone:string;density:string;fontSize:string;
 showProcess:boolean;showTools:boolean;busyMode:string;attachmentsRead:boolean;workspaceWrite:boolean;databaseRead:boolean;memoryWrite:boolean;portfolioAccess:boolean;autoUpdateOnCheck:boolean;
 localFileWrite:boolean;thirdPartyMcp:boolean;unifiedBotLayout:boolean;
};
export async function reviewFetch(url:string,init:RequestInit){
 const years=window.prompt('先用历史行情模拟，再决定是否创建。模型决策可能消耗额度。请选择 1 至 5 年。','3');
 if(!years)throw Error('已取消创建');
 if(!/^[1-5]$/.test(years))throw Error('周期须为 1 至 5 年');
 const headers=new Headers(init.headers);
 headers.set('X-Chives-Simulate',years);
 const response=await fetch(url,{...init,headers});
 if(!response.ok)return response;
 const {historyReview:result,publication}=await response.clone().json();
 if(!result)return response;
 const info=result.from+' 至 '+result.through+'，结算 '+result.days+'/'+result.expected+' 天，成交 '+result.trades+' 笔，末次估值 '+(result.equity??'待核')+' 元。'+result.reason+'。记录编号 '+result.id;
 if(!result.allowed)throw Error(info);
 const approved=publication?await (await import('./FundPublicationReview')).reviewPublication(info,publication):
   window.confirm(info+'。保留并接续该账户？取消可返回修改后重测。');
 if(!approved)throw Error('未创建，历史记录已保存');
 headers.delete('X-Chives-Simulate');
 headers.set('X-Chives-Reviewed',result.receipt);
 return fetch(url,{...init,headers});
}
export async function desk<T>(section:string,method='GET',body?:unknown,keepalive=false):Promise<T>{
 const send=method==='POST'&&['fund-bot-install','fund-market'].includes(section.split('?')[0]!)?reviewFetch:fetch;
 const res=await send(appPath('/api/settings/desk/'+section),{method,...(keepalive?{keepalive}:{}),headers:{'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'},...(body===undefined?{}:{body:JSON.stringify(body)})});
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
   if(name===undefined)throw Error('已取消安装',{cause:error});
   if(!/^\p{Script=Han}{3,10}$/u.test(name))throw Error('本地名称须为3～10 个汉字',{cause:error});
   request={...body,name};
  }
 }
}
