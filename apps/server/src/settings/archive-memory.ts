import {recordRun} from './task-logs.js';
import {existsSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import type {Store} from '../store/index.js';
import {MemoryService} from '../memory/service.js';
import {memorySlug} from '../memory/policy.js';
import {writePrivateJson} from './interview-profile.js';
import {sampleReportSegment} from './style-report-turn.js';
import {CustomerReviewer,readJson,type ReviewJob,type Evidence} from './customer-review.js';

const DAY=86_400_000;
const dateAt=(ms:number)=>new Date(ms+8*3600_000).toISOString().slice(0,10);
const midnight=(day:string)=>Date.parse(day+'T00:00:00+08:00');
const key='ceo.archive.daily.';
type Access={enabled:boolean;portfolio:boolean;roles:{id:string;role:string}[];memoryOwner?:string};
type Scope={day:string;after:number};
type Input={evidence:Evidence;document:{conflicts?:unknown[];deletedMemories?:string[];day:string;readAt:string;roles:Access['roles'];memories:Record<string,ReturnType<MemoryService['list']>>;recent:unknown; priorAttributes:unknown; userIndex:string};after:number;more:boolean;access:string};

export class ArchiveMemory {
  private timer?:ReturnType<typeof setInterval>;
  private busy=false;
  private stopped=false;
  private nextAttempt=0;
  private failures=0;
  resume(){this.failures=0;this.nextAttempt=0;}

  constructor(private store:Store,private reviewer:CustomerReviewer,private memory:MemoryService,
    private access:()=>Access,private portfolio:(date:Date)=>Promise<Record<string,unknown>>,private now=()=>new Date(),private completed?:(day:string,report:string)=>void){}
  get running(){return this.busy;}
  status(){
    const through=this.store.settings.get<string>(key+'through')??null;
    return {kind:'archive' as const,id:'ceo-daily',botId:'advisor',title:'每日客户档案整理',enabled:true,
      conditionText:'始终开启 · 每日整理记忆、分析言行并校正客户属性，收盘后测算持仓与自选股',state:!this.access().enabled?'等待用户数据库权限':this.busy?'整理中':this.store.settings.get<string>(key+'error')||(through===dateAt(this.now().getTime()-DAY)?'已完成，等待下一日':'等待检查'),
      through,createdAt:this.store.settings.get<string>(key+'created')??this.now().toISOString()};
  }
  private closeStage?:Pick<import('./background-services.js').BackgroundService,'start'|'stop'>;
  start(closeStage?:Pick<import('./background-services.js').BackgroundService,'start'|'stop'>){
    if(this.timer)return;
    if(closeStage){this.closeStage=closeStage;closeStage.start(5_000);}
    this.store.settings.delete(key+'enabled');
    if(!this.store.settings.get(key+'created'))this.store.settings.set(key+'created',this.now().toISOString());
    void this.tick();this.timer=setInterval(()=>void this.tick(),30_000);this.timer.unref();
  }
  async stop(){this.stopped=true;if(this.timer)clearInterval(this.timer);await this.closeStage?.stop();}
  private async collect(scope:Scope,access:Access):Promise<Input>{
    const {day,after}=scope,begin=midnight(day);
    const messageQuery=`SELECT m.rowid n,m.id,m.role,m.content,m.created_at,m.bot_id,m.task_id FROM messages m
      JOIN tasks t ON t.id=m.task_id WHERE m.kind='text' AND m.role IN ('user','bot')
      AND t.depth=0 AND t.delegated=0 AND (t.origin IS NULL OR EXISTS
        (SELECT 1 FROM messages u WHERE u.task_id=t.id AND u.role='user' AND u.kind='text')) AND COALESCE(t.segment_reason,'')<>?`;
    const rows=this.store.db.prepare(messageQuery+' AND m.rowid>? AND m.created_at>=? AND m.created_at<? ORDER BY m.rowid LIMIT 51')
      .all(sampleReportSegment,after,new Date(begin).toISOString(),new Date(begin+DAY).toISOString());
    const history=this.store.db.prepare(messageQuery+' AND m.created_at>=? AND m.created_at<? AND (m.created_at<? OR m.rowid<=?) ORDER BY m.created_at DESC,m.rowid DESC LIMIT 60')
      .all(sampleReportSegment,new Date(begin-30*DAY).toISOString(),new Date(begin+DAY).toISOString(),new Date(begin).toISOString(),after);
    const evidence:Evidence={},allowed=new Set(access.roles.map(b=>b.id));
    let end=after,size=0;
    for(const row of rows.slice(0,50)){
      if(size>=22000)break;
      end=Number(row.n);
      if(!allowed.has(String(row.bot_id)))continue;
      evidence[String(row.id)]={role:row.role,text:row.content,bot:row.bot_id,at:row.created_at,task:row.task_id,message:row.id};
      size+=String(row.content).length;
    }
    for(const row of history){
      if(!allowed.has(String(row.bot_id)))continue;
      evidence[String(row.id)]={role:row.role,text:String(row.content).slice(0,800),bot:row.bot_id,at:row.created_at,task:row.task_id,message:row.id,carryForward:true};
    }
    const at=this.now();
    if(access.portfolio){
      const snapshot=await this.portfolio(new Date(begin+DAY-1));
      evidence.portfolio={role:'snapshot',readAt:at.toISOString(),...snapshot};
      if(Array.isArray(snapshot.liveTrades))snapshot.liveTrades.slice(0,120).forEach((trade,i)=>{evidence['trade-'+(i+1)]={role:'trade',record:trade};});
    }
    const memories=Object.fromEntries(access.roles.map(b=>[b.id,this.memory.list(b.id)]));
    const recentPath=join(this.reviewer.dir,'user-archive-state/ceo-recent.json');
    type RecentGroup={at:string;items:{text:string;refs:string[];resolved?:boolean}[]};
    const recent=existsSync(recentPath)?readJson<Record<string,RecentGroup>>(recentPath):{};
    const openRecent=Object.fromEntries(Object.entries(recent).flatMap(([source,group])=>
      group.items.flatMap((item,index)=>item.resolved?[]:[[source+':'+index,{...item,at:group.at}]])));
    const archiveDb=new DatabaseSync(join(this.reviewer.dir,'user/reviews/attribute-proposals.sqlite'),{readOnly:true});
    let priorAttributes;
    try{
      priorAttributes=archiveDb.prepare(`SELECT d.attribute,d.new_value,d.decision,d.reason,d.evidence,b.source_id,b.origin,b.effective_at
        FROM decisions d JOIN batches b USING(source_id) WHERE d.seq=(
          SELECT MAX(p.seq) FROM decisions p WHERE p.attribute=d.attribute AND p.decision=d.decision)
        ORDER BY d.attribute,d.decision`).all();
    }finally{archiveDb.close();}
    const userIndex=readFileSync(join(this.reviewer.dir,'user/user-index.md'),'utf8').slice(0,6000);
    const conflicts=Object.values(this.store.settings.get<Record<string,{bot:string}>>('ceo.archive.conflicts/'+day)??{}).filter(c=>allowed.has(c.bot));
    const deletedMemories=this.memory.deletedByUser(access.memoryOwner??'advisor').map(m=>m.title);
    return {document:{conflicts,deletedMemories,day,readAt:at.toISOString(),roles:access.roles,memories,recent:openRecent,priorAttributes,userIndex},evidence,after:end,more:rows.some(row=>Number(row.n)>end),access:JSON.stringify(access)};
  }
  private publishStaff(job:ReviewJob,input:Input,access:Access){
    const roles=new Set(input.document.roles.filter(b=>!access.memoryOwner||b.id===access.memoryOwner).map(b=>b.id));
    for(const item of job.review.staff){
      if(!roles.has(item.bot))continue;
      const texts=item.refs.map(ref=>input.evidence[ref]).filter(r=>r?.role==='user').map(r=>String(r!.text));
      if(!texts.some(t=>t.includes(item.quote)))continue;
      const old=this.memory.get(item.bot,memorySlug(item.title));
      if(old?.source==='user'||(old?.body===item.text))continue;
      this.memory.write({botId:item.bot,taskId:job.id,actor:'capture',candidate:{title:item.title,kind:'note',body:item.text,evidence:item.quote},userTexts:texts});
    }
    for(const item of job.review.retire){
      const before=input.document.memories[item.bot]?.find(m=>m.slug===item.slug);
      if(!before||!roles.has(item.bot))continue;
      this.memory.retireForReview(item.bot,before,item.reason,job.id);
    }
  }
  async tick(){
    if(this.busy||this.stopped||this.now().getTime()<this.nextAttempt||!this.access().enabled)return;
    this.busy=true;
    try{
      const yesterday=dateAt(this.now().getTime()-DAY);
      const through=this.store.settings.get<string>(key+'through');
      let scope=this.store.settings.get<Scope>(key+'cursor')??{day:through?dateAt(midnight(through)+DAY):yesterday,after:0};
      while(scope.day<=yesterday&&!this.stopped){
        this.store.settings.set(key+'cursor',scope);
        const access=this.access();if(!access.enabled)return;
        const id='daily-'+scope.day+'-'+scope.after;
        const plan=join(this.reviewer.dir,'user-archive-state',id+'-plan.json');
        let saved=existsSync(plan)?readJson<{input:Input;job:ReviewJob}>(plan):undefined;
        if(!saved||saved.input.access!==JSON.stringify(access)){
          const input=await this.collect(scope,access);
          const review=await this.reviewer.review('daily',input.document,input.evidence);
          saved={input,job:{id,kind:'daily',preset:this.reviewer.preset('daily'),at:new Date(midnight(scope.day)+DAY-1).toISOString(),evidence:input.evidence,review}};
          if(JSON.stringify(this.access())!==input.access||this.stopped)return;
          writePrivateJson(plan,saved);
        }
        if(this.stopped||JSON.stringify(this.access())!==saved.input.access)return;
        this.reviewer.publish(saved.job);
        this.publishStaff(saved.job,saved.input,access);
        const completedDay=scope.day;
        const reportKey=key+'report/'+completedDay;
        const parts=this.store.settings.get<Record<string,string>>(reportKey)??{};
        const count=saved.input.after>=0&&scope.after===0?saved.input.document.conflicts?.length:0;
        parts[saved.job.id]=saved.job.review.overview+(count?'\n已拦截 '+count+' 项过期档案变更。保留现值，仍有歧义时请本人重新确认。':'');
        this.store.settings.set(reportKey,parts);
        scope=saved.input.more?{day:scope.day,after:saved.input.after}:{day:dateAt(midnight(scope.day)+DAY),after:0};
        if(!saved.input.more){
          const report=completedDay+' 客户档案整理报告\n\n'+Object.values(parts).join('\n\n');
          writePrivateJson(join(this.reviewer.dir,'user-archive-state',completedDay+'-report.json'),{day:completedDay,at:this.now().toISOString(),report});
          this.completed?.(completedDay,report);
          this.store.settings.delete(reportKey);
          this.store.settings.set(key+'through',completedDay);
        }
        this.store.settings.set(key+'cursor',scope);this.store.settings.delete(key+'error');this.resume();
      }
    }catch(error){
      if(!this.stopped){
        recordRun(this.store,'archive','ceo-daily',{at:this.now().toISOString(),title:'档案整理未完成',
          detail:'整理进度已保留。请检查宿主连接、用户资料权限及模型返回格式，恢复后继续。'});
        this.store.settings.set(key+'error',error instanceof Error?error.message.slice(0,180):'整理失败，等待重试');this.nextAttempt=error instanceof Error&&error.message==='宿主缺少有效 API 密钥'
          ?Infinity:this.now().getTime()+Math.min(360,5*2**this.failures++)*60_000;}
    }finally{this.busy=false;}
  }
}
