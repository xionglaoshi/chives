import {appPath} from '../appPath';
export const groupNames={memory:'短期记忆',index:'用户索引',attributes:'用户属性与倾向卡',portfolio:'持仓与关注',wiki:'用户知识库',preferences:'我提出的要求',meetings:'会议记录',sources:'来源与归档记录',other:'其他用户数据'};
export type Group=keyof typeof groupNames;
export type DataFile={path:string;label:string;kind:string;groups:Group[];size:number;modified:string};
export type Note={text:string;refs:string[];id?:string;reason?:string};
export type Receipt={at:string;source?:string;diff:string;added:Note[];retained:Note[];closed:Note[]};
export type DataTask={id:string;status:string};
export type Attribute={key:string;value:unknown;definition:{id:string;label:string;meaning?:string;scale?:string;review_when?:string};finding?:{status:string;reason:string;refs:string[]};applied?:Decision;latest?:Decision};
type Decision={origin?:string;effective_at:string;reason:string;source_path:string;evidence:string;decision:string};
export type Position={code:string;name?:string;qty?:number;cost_price?:number;weight?:number;weight_pct?:number;note?:string};
export type Account={id:string;mode:string;as_of?:string;updated_at?:string;source?:unknown;positions:Position[]};
export type Library={issues?:string[];files:DataFile[];directories:string[];previews:Record<string,string>;attributes:Attribute[];
  cards:{id:string;title:string;reading:string;notes?:string[];review?:{text?:string;refs?:string[];source?:string};position?:{label?:string}}[];
  holdings:{accounts?:Account[];live_coverage?:string};watchlist:{code:string;name?:string;note?:string;addedAt?:string;source?:string}[];
  sources:{path:string;at:string;origin:string;fields:string[];cards?:string[]}[];reviewedAt?:string;reviewRevision?:string;
  memoryReceipt:Receipt|null;indexReceipt:{at:string;changed:string[];diff:string}|null;memoryTask:DataTask|null};
export type OpenFile=(path:string,reference?:string)=>void;
export const names:Record<string,string>={id:'编号',key:'参数键',label:'名称',name:'名称',version:'版本',code:'证券代码',qty:'数量',cost_price:'成本价',available_qty:'可用数量',price:'价格',cash:'现金',note:'备注',mode:'账户类型',accounts:'账户',positions:'持仓',live_coverage:'实盘覆盖',at:'日期',as_of:'快照日期',updated_at:'更新时间',updated:'更新时间',addedAt:'加入日期',entries:'关注股票',source:'来源',source_id:'来源编号',origin:'来源类型',source_path:'来源文件',effective_at:'生效时间',evidence:'依据',decisions:'属性变更',decision:'处理结果',reason:'原因',old_value:'原值',new_value:'新值',value:'现值',attribute:'属性',overview:'总经理解读',findings:'逐项复核',document:'提交资料',questions:'题目',selected:'用户回答',title:'标题',text:'正文',reading:'解读',position:'倾向',items:'条目',notes:'依据',preferences:'长期要求',refs:'来源编号',review:'复核',status:'状态',recent:'近期事项',scale:'取值口径',meaning:'定义',account:'账户',symbol:'证券',quantity:'数量',currency:'币种',executed_at:'成交时间',side:'方向',fees:'费用',trades:'成交记录',proposals:'待审提案',batches:'归档批次',sections:'知识库检索片段',applied:'已采纳',pending:'待核实',user_reported:'用户已登记',simulation:'模拟',live:'实盘',unknown:'未知',manual:'本人添加',observed:'行为记录',questionnaire:'问卷',dialogue:'对话',owner:'本人确认',provisional:'临时代填','manual-memory':'手动整理',path:'文件路径',body:'正文',market:'市场',seq:'序号'};
export function display(value:unknown):string{
  if(value==null)return '未记录';
  if(typeof value==='boolean')return value?'是':'否';
  if(Array.isArray(value))return value.length?value.map(display).join('、'):'无';
  if(typeof value==='object')return JSON.stringify(value);
  return names[String(value)]??String(value);
}
export function time(value?:string|null){if(!value)return '日期未知';const d=new Date(value);return isNaN(d.getTime())?value:d.toLocaleString('zh-CN',{hour12:false});}
export function size(bytes:number){return bytes<1024?bytes+' B':bytes<1024*1024?Math.ceil(bytes/1024)+' KB':(bytes/1024/1024).toFixed(1)+' MB';}
export function saveBlob(blob:Blob,name:string){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export async function downloadFile(action:'export'|'download',body:unknown){
  const res=await fetch(appPath('/api/settings/desk/user-library/'+action),{method:'POST',headers:{'content-type':'application/json','X-Chives-Kernel-Manager':'local'},body:JSON.stringify(body)});
  if(!res.ok)throw Error((await res.json()).error?.message??'导出失败');
  const name=res.headers.get('content-disposition')?.split("UTF-8''")[1];
  saveBlob(await res.blob(),name?decodeURIComponent(name):'Chives-用户数据');
}
export function csv(name:string,head:string[],rows:unknown[][]){
  const cell=(v:unknown)=>{const s=v==null?'':String(v);return '"'+(typeof v==='string'&&/^\s*[=+@-]/.test(s)?"'":'')+s.replaceAll('"','""')+'"';};
  saveBlob(new Blob(['\ufeff'+[head,...rows].map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),name+'.csv');
}
