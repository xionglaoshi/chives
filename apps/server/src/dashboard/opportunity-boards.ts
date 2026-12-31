import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {writePrivateJson} from '../settings/interview-profile.js';
import {shanghaiDayKey} from '../time.js';

type Spec={title:string;rule:string;url:string;columns:string[]};
type Rows=Record<string,unknown>[];
type Saved={id:string;publishedAt:string;board:{asOf:string;note:string;rows:Rows}};
type Status={state:'idle'|'running'|'ready'|'partial'|'error';startedAt?:string;finishedAt?:string;lastClose?:string;missing?:string[];reason?:string};
export type BoardCollector=(folder:string,signal:AbortSignal)=>Promise<{missing:string[]}>;
function read<T>(file:string):T|undefined{
  try{return JSON.parse(readFileSync(file,'utf8')) as T;}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
}
// Format legacy, locally collected rows on read as well as newly written rows.
function displayRow(id:string,row:Rows[number]){
  if(id!=='global'&&id!=='authors'&&id!=='rating')return row;
  const original=String(row.metric??'').trim();
  const match=id==='global'?/^(\d+(?:\.\d+)?)\s*分?$/.exec(original):
    (id==='authors'?/^(\d+)\s*[贴帖]?$/:/^(\d+)\s*家?$/).exec(original);
  const raw=id==='global'?row.score:id==='authors'?row.comments:
    Array.isArray(row.recommendingBrokers)?row.recommendingBrokers.length:undefined;
  const value=typeof raw==='number'?raw:match?Number(match[1]):NaN;
  const valid=Number.isFinite(value)&&value>=0&&(id==='global'||Number.isSafeInteger(value));
  return {...row,metric:valid?(id==='global'?value.toFixed(1):String(value)):'—'};
}
const exec=promisify(execFile);
export function localCollector(root:string):BoardCollector{
  return async(folder,signal)=>{
    const python=process.env.CALENDAR_PYTHON||(process.platform==='win32'?'python':'python3');
    const {stdout}=await exec(python,[join(root,'scripts/hotspots/generate.py'),'--data',folder],
      {cwd:root,signal,timeout:45*60_000,windowsHide:true,env:{...process.env,CHIVES_NODE:process.execPath,PYTHONIOENCODING:'utf-8'}});
    return JSON.parse(stdout.trim().split(/\r?\n/).at(-1)!);
  };
}
export class OpportunityBoards {
  private folder:string;
  private job:Promise<void>|undefined;
  private abort:AbortController|undefined;
  constructor(private options:{root:string;data:string;now:()=>Date;closedDay:(at:Date)=>string|undefined;collect:BoardCollector}){
    this.folder=join(options.data,'user','opportunity-board-data');
  }
  private specs(){return read<Record<string,Spec>>(join(this.options.root,'config/opportunity-boards.json'))??{};}
  private status():Status{
    const s=read<Status>(join(this.folder,'refresh.json'))??{state:'idle'};
    return !this.job&&s.state==='running'?{...s,state:'error',reason:'上次刷新中断，可重新刷新。'}:s;
  }
  summary(){
    const {state,finishedAt,lastClose,missing}=this.status();
    return {state,finishedAt,lastClose,missing:missing?.length??0};
  }
  private save(s:Status){writePrivateJson(join(this.folder,'refresh.json'),s);}
  view(){
    const status=this.status(),retained:string[]=[],stamps:string[]=[];
    const boards=Object.fromEntries(Object.entries(this.specs()).map(([id,spec])=>{
      const local=read<Saved>(join(this.folder,id+'.json'));
      const b=local?.id===id&&Array.isArray(local.board?.rows)?local.board:undefined;
      if(b&&local){stamps.push(local.publishedAt);if(status.missing?.includes(id))retained.push(id);}
      return [id,{title:spec.title,note:spec.rule,rule:spec.rule,sourceNote:b?.note??'',url:spec.url,columns:spec.columns,publishedAt:b?local?.publishedAt??'':'',asOf:b?.asOf??'',rows:b?.rows.map(row=>displayRow(id,row))??[]}];
    }));
    return {mode:'local',snapshot:{schema:1,publishedAt:stamps.sort().at(-1)??'',boards,retained},status};
  }
  evidence(){
    const snapshot=this.view().snapshot;
    const boards=Object.fromEntries(Object.entries(snapshot.boards).filter(([,v])=>v.rows.length));
    return Object.keys(boards).length?{...snapshot,boards}:null;
  }
  start(automatic=false){
    if(this.job)return;
    const at=this.options.now(),last=this.status(),day=shanghaiDayKey(at);
    const closed=this.options.closedDay(at)===day;
    if(automatic&&(!closed||last.lastClose===day))return;
    const current:Status={...last,state:'running',startedAt:at.toISOString()};
    delete current.reason;delete current.finishedAt;
    this.save(current);
    const controller=new AbortController();this.abort=controller;
    const keys=Object.keys(this.specs());
    const finish=(state:Status['state'],missing:string[],reason?:string)=>this.save({...current,state,missing,
      ...(reason?{reason}:{}),finishedAt:this.options.now().toISOString(),...(closed&&!controller.signal.aborted?{lastClose:day}:{})});
    this.job=Promise.resolve().then(()=>this.options.collect(this.folder,controller.signal)).then(r=>{
      if(!Array.isArray(r.missing)||r.missing.some(id=>!keys.includes(id)))throw Error('榜单采集回执无效');
      const n=r.missing.length;
      finish(!n?'ready':n===keys.length?'error':'partial',r.missing,n===keys.length?'本次未取得有效数据。':undefined);
    }).catch(()=>finish('error',keys,controller.signal.aborted?'本次刷新中断。':'未能完成本地采集，请检查数据源或采集环境后重试。')).finally(()=>{this.job=undefined;this.abort=undefined;});
  }
  async idle(){await this.job;}
  async stop(){this.abort?.abort();await this.idle();}
}
