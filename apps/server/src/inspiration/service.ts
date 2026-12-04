import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import type {Store} from '../store/index.js';
import {transaction} from '../store/db.js';
import type {EventBus} from '../events/index.js';
import {toMessageDto,toTaskDto} from '../api/dto.js';
import type {NotificationService} from '../notifications/service.js';

export const roles=['ceo','cio','cro','trader','analyst'] as const;
export type Role=typeof roles[number];
export type Fact={id:string; at:string; text:string; url?:string; story?:string};
export type Brief={facts:Fact[]; context:unknown};
export type ModelCall=(role:Role|'editor',instructions:string,input:unknown)=>Promise<unknown>;
const proposal=z.object({candidate:z.object({title:z.string().trim().min(2).max(80),body:z.string().trim().min(10).max(360),
  angle:z.string().min(1).max(100),subject:z.string().min(1).max(120),claim:z.string().min(2).max(240),
  evidence:z.array(z.string()).min(1).max(3)}).nullable()});
const verdict=z.object({decisions:z.array(z.object({bot:z.enum(roles),action:z.enum(['new','progress','skip']),
  prior:z.string(),quote:z.string(),reason:z.string().min(1)})).max(5)});
type Draft=NonNullable<z.infer<typeof proposal>['candidate']>&{bot:Role;facts:Fact[]};
export type History={id:string;bot:string;title:string;body:string;subject:string;angle:string;claim?:string;facts:Fact[];at:string};
type Options={store:Store;repo:string;now:()=>Date;active:(role:Role)=>boolean;
  brief:(bot:Role,at:Date)=>Promise<Brief>; call:ModelCall;persona:(bot:Role)=>string;
  notifications:NotificationService;bus:EventBus; dailyLimit:number};
export const beijingDay=(at:Date)=>new Date(at.getTime()+8*3600000).toISOString().slice(0,10);
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const signature=(f:Fact)=>hash(f.text.replace(/[\p{P}\s]/gu,'').toLowerCase());
const key=(s:string)=>s.replace(/[\s\p{P}]/gu,'').toLowerCase();
const prompt=(root:string,name:string)=>readFileSync(join(root,'presets/inspiration',name+'.md'),'utf8');
// Large watch histories must fit a provider's context without dropping the oldest signals.
async function review(call:ModelCall,instructions:string,now:string,history:History[],candidates:Draft[]){
  type Decision=z.infer<typeof verdict>['decisions'][number];
  const groups:History[][]=[[]];let size=0;
  for(const item of history){
    const weight=JSON.stringify(item).length;
    if(size&&size+weight>18000){groups.push([]);size=0;}
    groups.at(-1)!.push(item);size+=weight;
  }
  const ask=async(p:string,h:History[],c:Draft[])=>verdict.parse(await call('editor',p,{now,history:h,candidates:c})).decisions;
  if(groups.length===1)return ask(instructions,history,candidates);
  const blocked=new Map<Role,Decision>(),progress=new Map<Role,Decision>();
  for(const group of groups){
    const pending=candidates.filter(d=>!blocked.has(d.bot));
    if(!pending.length)break;
    const votes=await ask(instructions+'\n本步仅与这批历史核对。岗位之间的本轮择优由最后一步办理。每个岗位逐一返回。',group,pending);
    for(const d of pending){
      const v=votes.find(x=>x.bot===d.bot);
      if(!v||v.action==='skip'){blocked.set(d.bot,v??{bot:d.bot,action:'skip',prior:'',quote:'',reason:'历史核对未完整放行'});continue;}
      if(v.action==='progress'){
        const ref=group.find(h=>h.id===v.prior);
        if(!ref){blocked.set(d.bot,{...v,action:'skip',reason:'进展没有指向该批历史原文'});continue;}
        const previous=progress.get(d.bot);
        if(!previous||ref.at>=(history.find(h=>h.id===previous.prior)?.at??''))progress.set(d.bot,v);
      }
    }
  }
  const survivors=candidates.filter(d=>!blocked.has(d.bot));
  if(!survivors.length)return [...blocked.values()];
  const refs=new Set([...progress.values()].map(v=>v.prior));
  const final=await ask(instructions+'\n各批历史已经核对。现在比较本轮岗位，仅保留最适合的一条，并复核关联的原消息。',history.filter(h=>refs.has(h.id)),survivors);
  return [...final.filter(v=>!blocked.has(v.bot)).map(v=>v.action==='skip'?v:progress.get(v.bot)??v),...blocked.values()];
}
export class Inspiration {
  private busy=false;
  constructor(private opt:Options){}
  async run(slot:string){
    const o=this.opt,now=o.now(),at=now.toISOString(),day=beijingDay(now),runId=day+'/'+slot;
    const historyStart=new Date(Date.parse(day+'T00:00:00+08:00')-2*86400000).toISOString();
    const audit:{bot:string;reason:string;sent?:boolean}[]=[];
    const attempts=o.store.settings.get<Record<string,{at:string;tries:number;done:boolean}>>('inspiration/checks')??{};
    const last=attempts[runId];
    if(this.busy||last?.done||last&&(last.tries>=2||+now-Date.parse(last.at)<600000))return audit;
    this.busy=true;
    try{
      for(const id of Object.keys(attempts))if(id.slice(0,10)<beijingDay(new Date(historyStart)))delete attempts[id];
      attempts[runId]={at,tries:(last?.tries??0)+1,done:false};
      o.store.settings.set('inspiration/checks',attempts);
      const history=o.store.db.prepare('SELECT record FROM inspiration_log WHERE at BETWEEN ? AND ? ORDER BY at').all(historyStart,at)
        .map(row=>JSON.parse(String(row.record)) as History);
      const recentWatch=o.store.db.prepare("SELECT id,botId,title,detail,createdAt FROM watch_inbox WHERE createdAt BETWEEN ? AND ? ORDER BY createdAt DESC").all(historyStart,at)
        .map(row=>({id:String(row.id),bot:String(row.botId),title:String(row.title),body:String(row.detail),at:String(row.createdAt),facts:[] as Fact[],angle:'盯盘已发',subject:''}));
      const dialogues=o.store.db.prepare(`SELECT m.id,m.bot_id,m.created_at,m.content,coalesce(t.title,'') title FROM messages m
        LEFT JOIN tasks t ON t.id=m.task_id WHERE m.role='bot' AND m.kind IN ('text','proactive')
        AND coalesce(t.origin,'') NOT IN ('technical','inspiration') AND m.created_at BETWEEN ? AND ? ORDER BY m.created_at DESC`).all(historyStart,at)
        .map(r=>({id:String(r.id),bot:String(r.bot_id),at:String(r.created_at),title:String(r.title),body:String(r.content),facts:[] as Fact[],angle:'会话已发',subject:''}));
      const past:History[]=[...history,...recentWatch,...dialogues];
      let remaining=o.dailyLimit-history.filter(h=>beijingDay(new Date(h.at))===day).length;
      if(remaining<=0){attempts[runId]!.done=true;o.store.settings.set('inspiration/checks',attempts);return audit;}
      const active=roles.filter(o.active);
      const shared=prompt(o.repo,'common');
      const candidates=await Promise.all(active.map(async bot=>{
        try{
          const {facts,context}=await o.brief(bot,now);
          const valid=facts.filter(f=>Number.isFinite(Date.parse(f.at))&&Date.parse(f.at)<=+now&&Date.parse(f.at)>=Date.parse(historyStart));
          if(!valid.length){audit.push({bot,reason:'无近期证据'});return;}
          const raw=await o.call(bot,[shared,prompt(o.repo,bot),o.persona(bot)].join('\n\n'),
            {date:day,context,facts:valid,recent:past.filter(h=>h.bot===bot).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,30).map(h=>({title:h.title,body:h.body.slice(0,500),angle:h.angle}))});
          const c=proposal.parse(raw).candidate;
          if(!c){audit.push({bot,reason:'岗位判断本轮无需提醒'});return;}
          const refs=c.evidence.map(id=>valid.find(f=>f.id===id));
          if(refs.some(f=>!f)){audit.push({bot,reason:'缺少可核验依据'});return;}
          return {...c,bot,facts:refs as Fact[],context};
        }catch(err){audit.push({bot,reason:'候选失败：'+(err instanceof Error?err.name:'Error')});}
      }));
      const drafts=candidates.filter(d=>d!==undefined);
      if(drafts.length){
        const needles=drafts.flatMap(d=>[d.subject,...(d.body.match(/[0-9]{6}|[\p{Script=Han}]{2,4}(?:材料|科技|工业|设备|电气|集团|股份)/gu)??[])]);
        // Long conversations are excerpted around the company or subject. Never silently truncate the dates of the comparison.
        const comparison=past.map(h=>{
          if(h.facts.length||h.body.length<450)return h;
          const match=needles.map(n=>h.body.indexOf(n)).find(i=>i>=0)??0;
          return {...h,body:h.body.slice(0,100)+'…'+h.body.slice(Math.max(0,match-80),match+350)};
        });
        const decisions=await review(o.call,prompt(o.repo,'editor'),at,comparison,drafts);
        const seen=new Set<string>();
        for(const v of decisions){
          const d=drafts.find(x=>x.bot===v.bot);
          if(!d||seen.has(d.bot))continue;
          seen.add(d.bot);
          if(v.action==='skip'||!remaining||!o.active(d.bot)){audit.push({bot:d.bot,reason:v.action==='skip'?v.reason:'额度或岗位状态'});continue;}
          const cited=d.facts;
          const overlaps=past.filter(h=>h.facts.some(f=>cited.some(e=>f.story&&f.story===e.story||f.id===e.id||signature(f)===signature(e)))||
            key(d.claim).length>=8&&key(h.body).includes(key(d.claim))||h.claim&&key(h.claim)===key(d.claim)||h.subject&&key(h.subject)===key(d.subject)&&key(h.title)===key(d.title));
          const prior=past.find(h=>h.id===v.prior);
          const newFacts=cited.filter(e=>!past.some(h=>h.facts.some(f=>signature(f)===signature(e))));
          if(!newFacts.length||v.action==='new'&&overlaps.length||
            v.action==='progress'&&(!prior||(overlaps.length>0&&!overlaps.includes(prior))||v.quote.trim().length<4||!newFacts.some(f=>Date.parse(f.at)>Date.parse(prior.at)&&f.text.includes(v.quote.trim())))){
            audit.push({bot:d.bot,reason:'相同事件缺少可核验的新进展'});continue;
          }
          const record=this.post(d,at);
          past.push(record);remaining--;audit.push({bot:d.bot,reason:v.reason,sent:true});
        }
        for(const d of drafts)if(!seen.has(d.bot))audit.push({bot:d.bot,reason:'审阅未放行'});
      }
      attempts[runId]!.done=!audit.some(a=>a.reason.startsWith('候选失败'));
      o.store.settings.set('inspiration/checks',attempts);
      o.store.settings.set('inspiration/lastReview',{at,slot,audit});
      return audit;
    }finally{this.busy=false;}
  }
  private post(d:Draft,at:string):History{
    const {store,bus,notifications}=this.opt;
    const refs=d.facts.filter(f=>f.url&&/^https?:\/\//i.test(f.url)).map((f,i)=>'[来源'+(i+1)+']('+encodeURI(f.url!).replaceAll(')','%29')+')');
    const content=[d.body,...(refs.length?[refs.join(' · ')]:[])].join('\n\n');
    const result=transaction(store.db,()=>{
      const task=store.tasks.create({botId:d.bot,startedAt:at,origin:'inspiration',title:d.title,brief:d.claim});
      const message=store.messages.append({id:randomUUID(),taskId:task.id,botId:d.bot,role:'bot',kind:'text',content,
        meta:{source:'inspiration',angle:d.angle,evidence:d.facts},createdAt:at});
      const finished=store.tasks.finish(task.id,'done',at);
      const record={id:message.id,bot:d.bot,angle:d.angle,subject:d.subject,claim:d.claim,title:d.title,body:d.body,facts:d.facts,at};
      store.db.prepare('INSERT INTO inspiration_log(id,at,bot,task_id,record) VALUES(?,?,?,?,?)')
        .run(message.id,at,d.bot,task.id,JSON.stringify(record));
      const notice=store.notifications.add({id:'inspiration:'+message.id,taskId:task.id,messageId:message.id,botId:d.bot,
        title:d.title,body:d.body,level:'info',inboxKind:'inspiration',createdAt:at});
      return {record,message,finished,notice};
    });
    bus.publish({type:'task.updated',botId:d.bot,taskId:result.finished.id,task:toTaskDto(result.finished)});
    bus.publish({type:'message.created',botId:d.bot,taskId:result.finished.id,message:toMessageDto(result.message)});
    if(result.notice)notifications.publishCreated(result.notice);
    return result.record;
  }
}
