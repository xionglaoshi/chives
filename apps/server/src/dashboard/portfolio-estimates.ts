import {AwaitingClose} from './portfolio-evidence.js';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {writePrivateJson} from '../settings/interview-profile.js';
import {AppError} from '../errors.js';
import {shanghaiDayKey} from '../time.js';

export const estimateKinds=['value','outlook'] as const;
export type EstimateKind=typeof estimateKinds[number];
export const estimateRoles={value:'advisor',outlook:'advisor'} as const;
export type Stock={code:string;name:string};
const reason=z.string().trim().min(1).max(1800),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const common={code:z.string(),asOf:day,basis:reason};
export const valueAnswer=z.object({...common,low:z.number().finite().positive().nullable(),high:z.number().finite().positive().nullable()})
  .refine(v=>v.low===null?v.high===null:v.high!==null&&v.high>=v.low,{message:'合理股价区间无效'});
export const outlookAnswer=z.object({...common,score:z.number().int().min(-5).max(5).nullable()});
const result=z.object({asOf:day,at:z.string(),bot:z.enum(['advisor','analyst','mmo','trader']).transform(bot => bot === 'trader' ? 'mmo' : bot),basis:reason,low:z.number().nullable().optional(),high:z.number().nullable().optional(),score:z.number().nullable().optional()});
const job=z.object({day,stage:z.enum(['queued','working','done','error']),automatic:z.boolean(),attempts:z.number().int(),waitingClose:z.boolean().optional(),at:z.string(),error:z.string().optional(),last:result.optional()});
const row=z.object({value:job.optional(),outlook:job.optional()});
const ledger=z.object({version:z.literal(1),stocks:z.record(z.string(),row)});
type Job=z.infer<typeof job>;
type Ledger=z.infer<typeof ledger>;
interface Options {
  data:string;now:()=>Date;closedDay:(at:Date)=>string|undefined;autoAllowed:()=>boolean;
  members:()=>Promise<Stock[]>;permitted:(kind:EstimateKind)=>boolean;
  onReport?:(day:string,key:string,text:string)=>void;
  onResult?:(row:import('../api/protocol.js').TaskLogDto)=>void;
  calculate:(stock:Stock,kind:EstimateKind,day:string)=>Promise<unknown>;
}
const valid=(code:string)=>/^\d{6}\.(SH|SZ|BJ)$/.test(code);
export class PortfolioEstimates {
  private readonly file:string;
  private db?:Ledger;private workers=new Map<EstimateKind,Promise<void>>();
  private stopped=false;
  constructor(private o:Options){this.file=join(o.data,'user','portfolio','ai-estimates.json');}
  private read(){
    if(!this.db){
      try{this.db=ledger.parse(JSON.parse(readFileSync(this.file,'utf8')));}
      catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw new AppError(409,'estimate_file','本地 AI 测算文件异常，请检查备份。');
        this.db={version:1,stocks:{}};}
      for(const r of Object.values(this.db.stocks)) for(const k of estimateKinds)if(r[k]?.stage==='working')r[k].stage='queued';
    }
    return this.db;
  }
  private save(){writePrivateJson(this.file,this.read());}
  view(code:string){
    const r=this.read().stocks[code];if(!r)return null;
    const meta=(j:Job|undefined)=>j?{state:j.waitingClose&&j.day===shanghaiDayKey(this.o.now())?'waiting':j.stage,day:j.day,asOf:j.last?.asOf,measuredAt:j.last?.at,basis:j.last?.basis,error:j.error}:null;
    return {low:r.value?.last?.low??null,high:r.value?.last?.high??null,score:r.outlook?.last?.score??null,value:meta(r.value),outlook:meta(r.outlook)};
  }
  forget(code:string){if(this.read().stocks[code]){delete this.read().stocks[code];this.save();}}
  private enqueue(code:string,k:EstimateKind,date:string,automatic:boolean){
    const r=this.read().stocks[code]??={},prev=r[k],now=this.o.now();
    if(prev&&(prev.stage==='working'||prev.stage==='queued'))return false;
    if(automatic&&prev?.day===date&&(prev.stage==='done'||prev.attempts>=3||+now-Date.parse(prev.at)<15*60000))return false;
    r[k]={day:date,stage:'queued',automatic,at:now.toISOString(),attempts:prev?.day===date?prev.attempts+1:1,...(prev?.last?{last:prev.last}:{})};
    return true;
  }
  request(code:string,k:EstimateKind){
    if(!valid(code)||!estimateKinds.includes(k))throw new AppError(400,'estimate_request','请选择有效的证券与测算项目。');
    if(!this.o.permitted(k))throw new AppError(403,'estimate_permission','请先启用负责该项的岗位并允许读取用户数据。');
    const date=this.o.closedDay(this.o.now());if(!date)throw new AppError(503,'estimate_calendar','未找到已收盘交易日。');
    if(this.enqueue(code,k,date,false))this.save();this.kick();return this.view(code);
  }
  async tick(){
    if(this.stopped)return;
    const at=this.o.now(),date=this.o.closedDay(at);
    if(date&&date===shanghaiDayKey(at)&&this.o.autoAllowed()&&estimateKinds.some(k=>this.o.permitted(k))){
      const stocks=await this.o.members();if(this.stopped)return;
      let changed=false;
      for(const {code} of stocks)if(valid(code))for(const k of estimateKinds)if(this.o.permitted(k)&&this.enqueue(code,k,date,true))changed=true;
      if(changed)this.save();
    }
    this.kick();
  }
  private kick(){for(const k of estimateKinds)if(!this.stopped&&!this.workers.has(k)){
    const work=Promise.resolve().then(()=>this.drain(k)).catch(e=>console.error('本地 AI 测算队列暂不可用',e instanceof Error?e.message:'读取失败')).finally(()=>this.workers.delete(k));
    this.workers.set(k,work);
  }}
  private async drain(k:EstimateKind){
    while(!this.stopped){
      const selected=Object.entries(this.read().stocks).filter(([,r])=>r[k]?.stage==='queued').sort((a,b)=>Number(a[1][k]!.automatic)-Number(b[1][k]!.automatic))[0];
      if(!selected)return;
      const [code,r]=selected,j=r[k]!;j.stage='working';this.save();
      try{
        if(!this.o.permitted(k)||(j.automatic&&!this.o.autoAllowed()))throw Error('后台权限已关闭。');
        const stock=(await this.o.members()).find(s=>s.code===code);
        if(!stock)throw Error('不在获准读取的持仓或自选股中。');
        const answer=await this.o.calculate(stock,k,j.day);
        const v=k==='value'?valueAnswer.parse(answer):outlookAnswer.parse(answer);
        if(v.code!==code||v.asOf!==j.day)throw Error('返回结果的证券或交易日不符。');
        if(!this.o.permitted(k)||(j.automatic&&!this.o.autoAllowed())||!(await this.o.members()).some(s=>s.code===code))throw Error('证券范围或岗位权限已变更。');
        if(this.read().stocks[code]?.[k]!==j)continue;
        if(j.last&&(('low' in v&&v.low===null&&j.last.low!=null)||('score' in v&&v.score===null&&j.last.score!=null)))throw Error('本期依据不足，保留上次结果。'+v.basis);
        j.last={...v,at:this.o.now().toISOString(),bot:estimateRoles[k]};j.stage='done';delete j.error;
      }catch(e){
        // Data availability is checked before dispatch. A late close cannot consume a model retry.
        if(j.automatic&&e instanceof AwaitingClose){j.waitingClose=true;j.attempts=Math.max(0,j.attempts-1);}
        j.stage='error';j.error=e instanceof z.ZodError?'岗位输出未通过校验，可重试。':String(e instanceof Error?e.message:'测算失败，请重试。').slice(0,180);}
      j.at=this.o.now().toISOString();this.save();
      if(j.automatic&&this.read().stocks[code]?.[k]===j){
        this.o.onResult?.(this.receipt(code,k,j));
        // Emit one summary after both workers settle. Waiting for data is not a report.
        if(this.o.onReport&&this.o.autoAllowed()&&estimateKinds.every(kind=>this.o.permitted(kind))){
          const batch=Object.entries(this.read().stocks).flatMap(([symbol,items])=>estimateKinds.flatMap(kind=>{
            const value=items[kind];
            return value?.automatic&&value.day===j.day?[{symbol,kind,value}]:[];
          }));
          if(batch.length&&batch.every(({value:v})=>v.stage==='done'||v.stage==='error'&&!v.waitingClose&&v.attempts>=3)){
            const body=batch.map(({symbol,kind,value:v})=>{
              const entry=this.receipt(symbol,kind,v);
              return entry.title+'\n'+(v.stage==='done'?entry.detail:'本次测算未完成，请在任务日志查看原因。');
            }).join('\n\n');
            this.o.onReport(j.day,JSON.stringify(batch.map(b=>[b.symbol,b.kind,b.value.at])),body);
          }
        }
      }
    }
  }
  private receipt(code:string,k:EstimateKind,j:Job){
    const v=j.last;
    const value=k==='value'?(v?.low==null?'区间待核':v.low+'–'+v.high+' 元'):(v?.score==null?'评分待核':'评分 '+v.score);
    const name=code+' · '+(k==='value'?'合理股价':'后市预测');
    if(j.waitingClose)return {at:j.at,title:name+' · 等待收盘行情',detail:j.day+' · '+j.error+' 当日每 15 分钟复查，未调用模型。'};
    return {at:j.at,title:name+(j.stage==='error'?' · 失败':''),
      detail:j.day+' · 第 '+j.attempts+' 次 · '+(j.stage==='error'?(j.error??'测算失败'):value+'\n'+v?.basis)};
  }
  // The worker owns loading the ledger. A settings visit never starts a worker or reads stock details.
  summary(){
    if(!this.db)return null;
    const counts={working:0,done:0,queued:0,error:0,day:''};
    for(const items of Object.values(this.db.stocks))for(const kind of estimateKinds){
      const j=items[kind];
      if(!j?.automatic||j.day<counts.day)continue;
      if(j.day>counts.day)Object.assign(counts,{day:j.day,working:0,done:0,queued:0,error:0});
      counts[j.stage]++;
    }
    return counts;
  }
  latestAutomatic(){
    return Object.entries(this.read().stocks).flatMap(([code,items])=>estimateKinds.flatMap(k=>{
      const job=items[k];
      return job?.automatic&&(job.stage==='done'||job.stage==='error')?[this.receipt(code,k,job)]:[];
    }));
  }
  async idle(){await Promise.all(this.workers.values());}
  async stop(){this.stopped=true;await this.idle();}
}
