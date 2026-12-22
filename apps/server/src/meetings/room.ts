import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {meetingSeats,meetingSeatNames,type Seat,type Meeting,type MeetingRound,type MeetingSpeech,type Ballot} from '../api/meeting.js';
import {AppError} from '../errors.js';
import {DEFAULT_REPO_ROOT} from '../config.js';
import {withMeetingPolicy} from './policy.js';
import {defaultOpening} from './opening.js';
export const jobs = meetingSeatNames;
const ballots:Ballot[]=['赞同','反对','弃权'];
type Stage='plan'|'research'|'receipt'|'summary'|'vote'|'close'|'suggest';
export type MeetingCall=(bot:Seat,stage:Stage,prompt:string,signal:AbortSignal,onText?:(text:string)=>void,files?:readonly string[])=>Promise<string>;
type WriteMemory=(m:Meeting)=>string;
const fail=(text:string,status=409)=>new AppError(status,'meeting',text);
const meetingIdleMs=60*60*1000;
const idleCloseReason='用户连续一小时未发送新消息，总顾问自动结束会议。';
const now=()=>new Date().toISOString();
const date=(s:string)=>new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit'});
const short=(s:unknown,n:number)=>typeof s==='string'?s.trim().slice(0,n):'';
function json(text:string){const s=text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,'');return JSON.parse(s);}
const agree=(r:MeetingRound,jobs:Record<string,string>)=>ballots.map(b=>b+'　'+(r.speeches.filter(s=>s.vote===b).map(s=>jobs[s.bot]).join('、')||'无')).join('\n');
function minutes(r:MeetingRound,jobs:Record<string,string>){return [r.questionNote||r.question,...r.speeches.map(s=>s.note?jobs[s.bot]+'：'+s.note:s.error?jobs[s.bot]+'：'+s.error:''),r.kind==='vote'?agree(r,jobs):'',r.summary].filter(Boolean).join('\n');}
function context(m:Meeting){const jobs=m.participants??meetingSeatNames;return JSON.stringify({时间:m.at,主题:m.topic,主持开场建议:m.opening?.proposal,历轮:m.rounds.map(r=>({用户:r.question,纪要:minutes(r,jobs).slice(0,2200),阶段:r.state})),最近发言:m.rounds.filter(r=>r.speeches.some(s=>s.text)).slice(-2).flatMap(r=>r.speeches.map(s=>({岗位:jobs[s.bot],原文:s.text.slice(0,3500)})))});}
function archiveFooter(m:Meeting){return m.phase==='closed'?'<!-- chives-meeting-v1 '+deflateRawSync(Buffer.from(JSON.stringify(m))).toString('base64')+' -->':'';}
const valid=(m:Meeting)=>m&&/^[0-9a-f-]{36}$/.test(m.id)&&/^\d{4}-\d{2}-\d{2}T/.test(m.at)&&Array.isArray(m.rounds)&&typeof m.topic==='string';
export function markdown(m:Meeting){const jobs=m.participants??meetingSeatNames;return ['# '+m.topic,'会议时间（北京时间）　'+date(m.at),'会议编号　'+m.id,'会议状态　'+({open:'进行中',closing:'收尾中','close-failed':'等待重试收尾',closed:'已结束'}[m.phase]),...(m.opening?['## 总顾问开场致辞',m.opening.greeting,m.opening.proposal,...(m.opening.sources.length?['议题依据　'+m.opening.sources.join('、')]:[])]:[]),'## 会议纪要',...m.rounds.map((r,i)=>'### '+(i+1)+'　'+(r.kind==='vote'?'投票':'提问')+'\n\n'+minutes(r,jobs)),'## 完整发言',...m.rounds.flatMap((r,i)=>['### 第 '+(i+1)+' 轮 · '+date(r.at),'**用户**\n\n'+r.question,...r.files.map(f=>'附件　'+f),...r.speeches.map(s=>'**'+jobs[s.bot]+'**\n\n'+[s.vote,s.text,s.error].filter(Boolean).join('\n\n')+(s.state==='cancelled'?'\n\n（已停止）':'')),'**主持归纳**\n\n'+(r.summary||r.error||'尚无归纳')]),...(m.pastClosings ?? []).flatMap(c=>['## 历次散会 · '+date(c.at),c.reason,c.conclusion]),'## 散会总结',m.closeReason,m.conclusion||'尚未结束',m.end?'结束时间（北京时间）　'+date(m.end):'',archiveFooter(m)].filter(Boolean).join('\n\n')+'\n';}
const historicalNames: Record<string, string> = {
 ceo:'总经理',cef:'首席经济学家',cio:'投研总监',cro:'风控总监',
 hqr:'量化总监',analyst:'个股研究员',mmo:'盯盘交易员',
};
function normalizeMeetingSeats(meeting: Meeting): void {
 for (const round of meeting.rounds) {
  for (const speech of round.speeches) {
   if (speech.bot === 'trader') speech.bot = 'mmo';
  }
 }
 if (!meeting.participants && meeting.rounds.some(round =>
   round.speeches.some(speech => Object.hasOwn(historicalNames, speech.bot)))) {
  meeting.participants = {...historicalNames};
 }
}
function atomic(file:string,text:string){const tmp=file+'.'+randomUUID()+'.tmp';writeFileSync(tmp,text,{mode:0o600});renameSync(tmp,file);}
const work=(bot:Seat,task:string):MeetingSpeech=>({bot,task,state:'waiting',text:'',note:''});
export class MeetingRooms {
 private chairCalls=new Map<string,Set<symbol>>();
 private rooms=new Map<string,Meeting>();private runners=new Map<string,AbortController>();private hints=new Map<string,{key:string;controller:AbortController;value:Promise<string>}>();private drafts=new Map<string,string>();
 private idleTimers=new Map<string,ReturnType<typeof setTimeout>>();
 private report?: (m:Meeting,archive:string)=>void;
 private reported=new Set<string>();
 private reportTimers=new Map<string,ReturnType<typeof setTimeout>>();
 onMinutesReady(report:(m:Meeting,archive:string)=>void){
  this.report=report;
  for(const m of [...this.rooms.values()].sort((a,b)=>a.end.localeCompare(b.end)))if(m.phase==='closed')this.deliverMinutes(m);
 }
 private deliverMinutes(m:Meeting){
  if (m.participants && !m.participants.advisor) return true;
  const round=m.rounds.at(-1);
  if(!this.report||m.phase!=='closed'||!round||!m.end||!m.conclusion.trim())return true;
  const key=m.id+':'+round.id;
  if(this.reported.has(key))return true;
  try{
   const raw=readFileSync(this.file(m),'utf8');
   if(raw!==markdown(m))throw Error('会议纪要与历史状态不一致');
   this.report(m,raw);
   this.reported.add(key);clearTimeout(this.reportTimers.get(key));this.reportTimers.delete(key);return true;
  }catch{
   if(!this.reportTimers.has(key)){
    console.warn('会议纪要尚未投递，保留原档，稍后重试。',m.id);
    const timer=setTimeout(()=>{this.reportTimers.delete(key);this.deliverMinutes(m);},30000);
    timer.unref();this.reportTimers.set(key,timer);
   }
   return false;
  }
 }
 private stateDir:string;private archiveDir:string;
 private readonly call:MeetingCall;
 constructor(data:string,invoke:MeetingCall,private memory:WriteMemory=()=>'',private materials:(bot:Seat,files:string[])=>string=()=>'', repoRoot=DEFAULT_REPO_ROOT,private roster:()=>{id:string,name:string,permanent:boolean}[]=()=>meetingSeats.map(id=>({id,name:jobs[id] ?? id,permanent:true}))){
  this.call=async(bot,stage,task,signal,onText,files)=>invoke(bot,stage,withMeetingPolicy(repoRoot,task),signal,onText,files);
  this.stateDir=join(data,'meeting-state');this.archiveDir=join(data,'user','meetings');
  const emptyStates=new Map<string,Meeting>();
  if(existsSync(this.stateDir))for(const file of readdirSync(this.stateDir).filter(s=>s.endsWith('.json'))){
   let m:Meeting;try{m=JSON.parse(readFileSync(join(this.stateDir,file),'utf8'));if(!valid(m)||file!==m.id+'.json')throw Error();normalizeMeetingSeats(m);}catch{console.warn('会议状态文件暂不可读，保留原件，尝试从用户纪要恢复。');continue;}if (m.phase !== 'closed' && m.participants && !m.participants.advisor) {
     if (!m.rounds.length) continue;
     this.interrupt(m,'原会议已随版本升级归档。');
     m.phase='closed';
     m.end=now();
     m.closeReason='升级至总顾问主持的会议';
     this.save(m);
   }
   if(!m.rounds.length){emptyStates.set(m.id,m);continue;}this.rooms.set(m.id,m);
   if(m.phase!=='closed'&&(m.phase==='closing'||m.rounds.some(r=>['working','queued'].includes(r.state)))){
    this.interrupt(m,'服务重启，本轮尚未完成。已收到的发言已保留。');
    if(m.phase==='closing'){m.phase='close-failed';m.error='服务重启，请重试结束会议。';}this.save(m);
   }
  }
  // A restored user-data archive is sufficient to reopen a finished session.
  if(existsSync(this.archiveDir))for(const f of readdirSync(this.archiveDir)){
   const id=/^\d{4}-\d{2}-\d{2}-([0-9a-f-]{36})\.md$/.exec(f)?.[1];if(!id||this.rooms.has(id))continue;
   try{const file=join(this.archiveDir,f),raw=readFileSync(file,'utf8'),empty=emptyStates.get(id);
    if(empty&&file===this.file(empty)&&raw===markdown(empty)){unlinkSync(file);continue;}
    const data=/<!-- chives-meeting-v1 ([A-Za-z0-9+/=]+) -->\s*$/.exec(raw)?.[1];if(!data)continue;
    const m:Meeting=JSON.parse(inflateRawSync(Buffer.from(data,'base64'),{maxOutputLength:64*1024*1024}).toString());if(!valid(m)||m.id!==id||m.phase!=='closed'||this.file(m)!==join(this.archiveDir,f))continue;
    normalizeMeetingSeats(m);
    if(!m.rounds.length){unlinkSync(file);continue;}
    emptyStates.delete(id);
    this.rooms.set(id,m);mkdirSync(this.stateDir,{recursive:true,mode:0o700});atomic(join(this.stateDir,id+'.json'),JSON.stringify(m));
   }catch{console.warn('一份会议纪要未能恢复，其他会议可继续使用。');}
  }
  // Never delete an unmatched archive, or its state, on the basis of an empty index alone.
  for(const [id,m] of emptyStates)if(!existsSync(this.file(m)))unlinkSync(join(this.stateDir,id+'.json'));
  for(const m of this.rooms.values())if(m.phase==='open')this.scheduleIdleClose(m);
 }
 private clearIdleTimer(id:string){
  clearTimeout(this.idleTimers.get(id));
  this.idleTimers.delete(id);
 }
 private idleDeadline(m:Meeting){
  return Date.parse(m.rounds[m.rounds.length-1]!.at)+meetingIdleMs;
 }
 private scheduleIdleClose(m:Meeting){
  this.clearIdleTimer(m.id);
  const timer=setTimeout(()=>{
   this.idleTimers.delete(m.id);
   if(!m.rounds.length){this.discard(m.id);return;}
   if(m.phase!=='open')return;
   if(Date.now()<this.idleDeadline(m)){this.scheduleIdleClose(m);return;}
   this.close(m.id,idleCloseReason);
  },m.rounds.length?Math.max(0,this.idleDeadline(m)-Date.now()):meetingIdleMs);
  timer.unref();
  this.idleTimers.set(m.id,timer);
 }
 private file(m:Meeting){
  const day=new Date(m.at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const current=join(this.archiveDir,day+'-'+m.id+'.md');
  if(day===m.at.slice(0,10)||existsSync(current))return current;
  const legacy=join(this.archiveDir,m.at.slice(0,10)+'-'+m.id+'.md');
  return existsSync(legacy)?legacy:current;
 }
 private save(m:Meeting){m.revision++;if(!m.rounds.length)return;mkdirSync(this.stateDir,{recursive:true,mode:0o700});mkdirSync(this.archiveDir,{recursive:true,mode:0o700});atomic(join(this.stateDir,m.id+'.json'),JSON.stringify(m));atomic(this.file(m),markdown(m));}
 private verify(m:Meeting){const expected=markdown(m);if(!existsSync(this.file(m))||readFileSync(this.file(m),'utf8')!==expected)atomic(this.file(m),expected);if(readFileSync(this.file(m),'utf8')!==expected)throw fail('会议归档未通过读回校验。',503);}
 private get(id:string){const m=this.rooms.get(id);if(!m)throw new AppError(404,'meeting_missing','没有找到这场会议。未发言的访问不会保留。');return m;}
 private current(){return [...this.rooms.values()].find(m=>m.rounds.length>0&&m.phase!=='closed');}
 open(){const existing=this.current();if(existing)return existing;
  const m:Meeting={participants:{advisor:jobs.advisor!},attendees:['advisor'],opening:defaultOpening(),id:randomUUID(),at:now(),topic:'等待第一个议题',phase:'open',end:'',rounds:[],conclusion:'',error:'',memoryNotice:'',revision:0};this.rooms.set(m.id,m);this.scheduleIdleClose(m);return m;
 }
 discard(id:string){
  const m=this.rooms.get(id);if(!m||m.rounds.length)return false;
  this.stopWork(m);this.clearIdleTimer(id);this.rooms.delete(id);return true;
 }
 list(){return [...this.rooms.values()].filter(m=>m.phase==='closed'&&m.rounds.length).sort((a,b)=>b.at.localeCompare(a.at)).map(({id,topic,at})=>({id,topic,at}));}
 read(id:string){const m=this.get(id);if(!m.rounds.length)this.scheduleIdleClose(m);if(m.phase==='closed'){
  this.verify(m);this.deliverMinutes(m);
 }return {meeting:m,history:this.list(),live:this.drafts.get(id)??'',chairBusy:!!this.chairCalls.get(id)?.size};}
 resume(id:string){
  const m=this.get(id);
  if (m.participants && !m.participants.advisor) throw fail('旧版会议已归档，请新建会议。');
  if(m.phase==='open')return m;
  if(m.phase!=='closed')throw fail('请完成会议收尾后再继续。');
  if(this.current())throw fail('已有会议进行中，请结束当前会议后再继续这场会议。');
  // Preparing the composer does not re-open the archive or start a timer.
  return m;
 }
 private reopen(m:Meeting){
  if (m.participants && !m.participants.advisor) throw fail('旧版会议已归档，请新建会议。');
  // The archive is rewritten by the next round. Preserve this edition in the conversation first.
  if(!this.deliverMinutes(m))throw fail('上次散会纪要仍在投递，请稍后继续会议。',503);
  m.pastClosings=[...(m.pastClosings ?? []),{
   at:m.end,conclusion:m.conclusion,...(m.closeReason?{reason:m.closeReason}:{}),
  }];
  m.phase='open';
  m.resumedAt=now();
  m.end='';
  m.conclusion='';
  m.error='';
  delete m.closeReason;
 }
 invite(id:string,bot:string){
  const m=this.get(id),member=this.roster().find(b=>b.id===bot);
  if(m.phase!=='open'||!member)throw fail('仅可邀请在岗成员加入进行中的会议',400);
  m.participants??={...jobs};
  m.attendees??=Object.keys(m.participants);
  if(m.attendees.includes(bot))return;
  m.participants[bot]??=member.name;
  m.attendees.push(bot);
  this.save(m);
 }
 remove(id:string,bot:string){
  const m=this.get(id);
  if(m.phase!=='open'||bot==='advisor')throw fail('只能在会议进行中移出基金经理。',400);
  const attendees=m.attendees??Object.keys(m.participants??jobs);
  if(!attendees.includes(bot))return;
  m.attendees=attendees.filter(member=>member!==bot);
  this.save(m);
 }
 submit(id:string,kind:'question'|'vote',question:string,key:string,files:string[]=[],resume=false){const m=this.get(id);
  if(!question.trim()||question.length>20000||!key||key.length>100)throw fail('请输入有效的问题。',400);
  if(m.rounds.some(r=>r.key===key))return m;
  if(m.phase==='closed'&&resume){this.resume(id);this.reopen(m);}
  else if(m.phase!=='open')throw fail('会议正在收尾或已经结束。');
  else if(!m.rounds.length&&this.current())throw fail('另一场会议已经开始，请返回工作台后进入当前会议。');
  else if(m.rounds.length&&Date.now()>=this.idleDeadline(m)){
   this.close(id,idleCloseReason);
   throw fail(idleCloseReason);
  }
  for(const round of m.rounds)for(const speech of round.speeches)if(speech.state==='raised')speech.state='read';
  const acceptedAt=now();this.cancelHint(id);if(!m.rounds.length){m.at=acceptedAt;m.topic=short(question,56);}m.rounds.push({id:randomUUID(),key,kind,question:question.trim(),files,at:acceptedAt,questionNote:'',state:'queued',speeches:[],summary:'',error:''});this.save(m);this.scheduleIdleClose(m);this.next(m);return m;
 }
 private cancelHint(id:string){this.hints.get(id)?.controller.abort();this.hints.delete(id);}
 private interrupt(m:Meeting,reason:string){for(const r of m.rounds)if(['working','queued'].includes(r.state)){r.state='interrupted';r.error=reason;for(const s of r.speeches)if(['waiting','thinking'].includes(s.state))s.state='cancelled';}}
 private stopWork(m:Meeting){this.chairCalls.delete(m.id);this.runners.get(m.id)?.abort();this.runners.delete(m.id);this.drafts.delete(m.id);this.cancelHint(m.id);}
 revokeAttachments(){
  for(const m of this.rooms.values()){
   if(m.phase!=='open')continue;
   const affected=m.rounds.filter(r=>r.files.length&&(r.state==='working'||r.state==='queued'));
   if(!affected.length)continue;
   if(affected.some(r=>r.state==='working'))this.stopWork(m);
   for(const r of affected){
    r.state='interrupted';r.error='附件读取权限已关闭，重新授权后可重试。';
    for(const s of r.speeches)if(s.state==='waiting'||s.state==='thinking')s.state='cancelled';
   }
   this.save(m);this.next(m);
  }
 }
 private next(m:Meeting){if(this.runners.has(m.id)||m.phase!=='open')return;
  const r=m.rounds.find(r=>r.state==='queued');if(!r)return;
  const ctrl=new AbortController();this.runners.set(m.id,ctrl);r.state='working';
  const eligible=new Set(this.roster().map(member=>member.id));
  r.attendees??=(m.attendees??Object.keys(m.participants??jobs)).filter(id=>eligible.has(id));
  this.save(m);
  void this.run(m,r,ctrl.signal).catch(e=>{if(!ctrl.signal.aborted){r.state='failed';r.error='本轮未完成，可重试。'+String(e instanceof Error?e.message:e).slice(0,140);this.save(m);}})
   .finally(()=>{if(this.runners.get(m.id)===ctrl){this.runners.delete(m.id);this.drafts.delete(m.id);this.next(m);}});
 }
 retry(id:string,roundId:string){const m=this.get(id),r=m.rounds.find(x=>x.id===roundId);if(!r||!['interrupted','failed'].includes(r.state)||m.phase!=='open')throw fail('当前不能重试该轮。');r.error='';r.state='queued';this.save(m);this.next(m);return m;}
 private async run(m:Meeting,r:MeetingRound,signal:AbortSignal){
  const ask=async(bot:Seat,stage:Stage,prompt:string,onText?:(s:string)=>void)=>{
   signal.throwIfAborted();const key=Symbol(stage),busy=this.chairCalls.get(m.id)??new Set<symbol>();
   if(bot==='advisor'){busy.add(key);this.chairCalls.set(m.id,busy);}
   const files=bot==='advisor'&&(stage==='plan'||stage==='summary')&&r.files.length?r.files:undefined;
   try{const text=await this.call(bot,stage,prompt,signal,onText,files);signal.throwIfAborted();return text;}
   finally{busy.delete(key);if(!busy.size&&this.chairCalls.get(m.id)===busy)this.chairCalls.delete(m.id);}
  };
  const jobs=m.participants??meetingSeatNames;
  const meetingSeats=r.attendees??Object.keys(jobs);
  const base=()=>context({...m,rounds:m.rounds.slice(0,m.rounds.indexOf(r)+1)})+'\n本轮用户原话：'+r.question;
  const managers=meetingSeats.filter(bot=>bot!=='advisor');
  const addressed=r.kind==='question'?meetingSeats.filter(bot=>
   r.question.split(/(?:^|[，。、；：！？,.!?\s])[@＠]/u).slice(1).some(part=>
    part.startsWith(jobs[bot]!) && /^(?:$|[，。、；：！？,.!?\s])/u.test(part.slice(jobs[bot]!.length)))):[];
  const direct=addressed.length===1&&addressed[0]==='advisor';
  if(direct&&!r.questionNote){
   r.questionNote=short(r.question,500);
   r.speeches=[];
   this.save(m);
  }
  if(!r.questionNote){
   const narrowDiscussion = /(?:^|[，。；\s])(?:只|仅)(?:请|让|派|听|由)/.test(r.question);
   const callAll = r.kind==='question' && !narrowDiscussion && !addressed.length;
   const specialists=addressed.length?managers.filter(bot=>addressed.includes(bot)):managers;
   const instruction='你是主持人。依据会议规范及用户本轮的具体要求重新判断分工，结合历轮更新主题和本轮问题摘要。'+(r.kind==='vote'?'本轮为正式投票，所有参会基金经理由程序统一派票，总顾问只主持，assignments 返回空数组。':('本轮为普通讨论。'+(addressed.length?'只向点名的基金经理派工。':callAll?'召集所有参会基金经理，各岗给出独立视角。':'按用户要求确定参与岗位，无需新研究时 assignments 返回空数组。')+'每岗只列一次，task 写明该岗子问题、要用的证据和适用口径。'))+'只输出 JSON {"topic":"会议主题","question":"本轮问题摘要","assignments":[{"bot":"岗位编号","task":"具体命令"}]}。可派岗位：'+specialists.map(b=>b+' '+jobs[b]).join('、')+'。';
   let ok=false;for(let i=0;i<2&&!ok;i++){const raw=await ask('advisor','plan',instruction+'\n'+base());try{const p=json(raw);if(!short(p.topic,80)||!short(p.question,500)||!Array.isArray(p.assignments))throw Error();
    const tasks=new Map<Seat,string>();if(r.kind==='question')for(const a of p.assignments){
     if(!specialists.includes(a?.bot)||!short(a.task,1000))continue;
     tasks.set(a.bot,short(a.task,1000));
    }
    if (callAll || addressed.length) for (const bot of specialists) {
     if (!tasks.has(bot)) tasks.set(bot, '从'+jobs[bot]+'职责出发回答本轮问题，给出独立依据及局限。');
    }
    m.topic=short(p.topic,80);r.questionNote=short(p.question,500);r.speeches=r.kind==='vote'?managers.map(b=>work(b,r.question)):[...tasks].map(([b,t])=>work(b,t));ok=true;this.save(m);
   }catch(e){if(i===1)throw fail('总顾问派工格式无效，未执行无效派单。',503);}}
  }
  // Each completed response goes to the chair for an attributed read-back before the seat raises its hand.
  let receipts:Promise<void>=Promise.resolve();
  const execute=async(s:MeetingSpeech)=>{
   if(['raised','read'].includes(s.state))return;
   try{
    if(!s.text){s.state='thinking';delete s.error;this.save(m);
     const result=await ask(s.bot,r.kind==='vote'?'vote':'research',r.kind==='vote'?
      '独立投票。问题不清楚或缺依据一律弃权，只输出 JSON {"vote":"赞同或反对或弃权","reason":"理由"}。不参考他人的票。\n'+r.question+'\n'+this.materials(s.bot,r.files)+'\n投票前背景：'+context({...m,rounds:m.rounds.slice(0,m.rounds.indexOf(r))}):
      '以'+jobs[s.bot]+'署名对用户发言，使用自己的研究工具，给出结论、依据和局限。不要代替其他岗位发言。'+'\n'+base()+'\n你的派工：'+s.task+'\n'+this.materials(s.bot,r.files));
     if(r.kind==='vote'){let v;try{v=json(result);}catch{}if(!v||!ballots.includes(v.vote)||!short(v.reason,2000))throw fail('未收到格式完整的选票。',503);s.vote=v.vote;s.text=v.reason.trim();}else s.text=result;
     s.state='ready';this.save(m);
    }
    const ack=receipts.then(async()=>{const note=await ask('advisor','receipt','读回以下反馈，用一句话忠实概括该岗位的观点及依据，保留异议，只写纪要。\n'+JSON.stringify({提问:r.question,岗位:jobs[s.bot],选票:s.vote,发言:s.text}));s.note=short(note,800);s.state=m.rounds.at(-1)===r?'raised':'read';this.save(m);});receipts=ack.catch(()=>{});await ack;
   }catch(e){if(signal.aborted)throw e;s.state='failed';s.error=(e instanceof Error?e.message:'未收到反馈').slice(0,160);this.save(m);}
  };
  // An unfinished round saved by an older version may still contain a chair ballot.
  r.speeches=r.speeches.filter(s=>s.bot!=='advisor'&&!direct);
  await Promise.all(r.speeches.map(execute));
  signal.throwIfAborted();
  const summaryInstruction=direct
   ? '用户本轮只点名了总顾问。以总顾问身份单独回答原问题，引用会议中已有的证据，缺少资料时如实说明。'
   : r.kind==='vote'
    ? '主持汇报程序记录的票数及基金经理各自理由。'+(r.speeches.filter(s=>s.vote==='弃权').length>2?'超过两票弃权，具体建议如何改写问题。':'')
    : r.speeches.length
     ? '以会议主持人的身份向用户解读本轮具名回报。依次交代共识、具名分歧、各自依据和待核实项。只有一人回报时说明观点归属。每条实质判断须归属于实际发言者，禁止发表主持人的独立投资判断。'
     : '本轮没有基金经理回报。可以具名回顾已有发言，或向用户澄清议题。只有总顾问在场时，请提示用户添加合适的基金经理参与讨论。禁止代替参会者独立回答原问题。';
  const feedback=r.speeches.map(s=>({岗位:jobs[s.bot],发言:s.text,选票:s.vote,状态:s.state,异常:s.error}));
  let report=await ask('advisor','summary',summaryInstruction+'标明未回报岗位，不得补造。\n'+base()+'\n本轮完整反馈：'+JSON.stringify(feedback),text=>{if(!signal.aborted)this.drafts.set(m.id,text);});
  if(r.kind==='vote'&&r.speeches.filter(s=>s.vote==='弃权').length>2){
   const revision=await ask('advisor','summary','三票以上弃权。结合弃权原因给出一条具体修改建议，以及可以原样重新提交的改写问题。直接输出这两句。\n'+JSON.stringify({原题:r.question,弃权理由:r.speeches.filter(s=>s.vote==='弃权').map(s=>s.text)}));
   report+='\n\n**建议改写投票问题**\n\n'+revision;
  }
  r.summary=report;r.state=r.speeches.some(s=>s.state==='failed')?'failed':'done';r.error=r.state==='failed'?'部分岗位未完成，可重试缺项。':'';m.memoryNotice=this.memory(m);this.save(m);
 }
 reveal(id:string,bot:Seat,roundIds?:readonly string[]){
  const m=this.get(id);if(!Object.hasOwn(m.participants??jobs,bot))throw fail('未知岗位',400);
  let changed=false;
  if(m.phase==='open')for(const r of m.rounds){
   if(roundIds&&!roundIds.includes(r.id))continue;
   for(const s of r.speeches)if(s.bot===bot&&s.state==='raised'){s.state='read';changed=true;}
  }
  if(changed)this.save(m);
  return m;
 }
 close(id:string,reason?:string){const m=this.get(id);if(!m.rounds.length){this.discard(id);return null;}if(m.phase==='closed'||m.phase==='closing')return m;this.clearIdleTimer(id);this.stopWork(m);
  if(reason)m.closeReason=reason;
  this.interrupt(m,(m.closeReason ?? '用户结束会议。')+'未完成的派工已停止。');m.phase='closing';m.error='';this.save(m);
  const ctrl=new AbortController();this.runners.set(id,ctrl);
  void(async()=>{try{
   if(!m.conclusion){
    const scope='只整理下列会议编号 '+m.id+' 的本场记录。其他会议、私聊记忆和开场猜测不作为本场发言或结论。没有证据的事项明确留空。';
    const instruction=scope+(m.closeReason ?? '')+'执行结束会议。根据全部议题及实际回报，具体总结共识、具名分歧和未决事项。标明未完成的任务、缺失选票。不要发起新研究。';
    let source=JSON.stringify(m.rounds);
    while(source.length>70000){const notes:string[]=[];for(let off=0;off<source.length;off+=28000){ctrl.signal.throwIfAborted();const n=await this.call('advisor','close',scope+'整理本段会议记录为不超过1000字的收尾材料。保留用户问题、岗位归属、依据、异议和未完成事项。\n'+source.slice(off,off+28000),ctrl.signal);notes.push(n.slice(0,2500));}source=notes.join('\n');}
    const text=await this.call('advisor','close',instruction+'\n'+source,ctrl.signal,text=>{if(!ctrl.signal.aborted)this.drafts.set(id,text);});ctrl.signal.throwIfAborted();
    if(!text.trim())throw Error('总顾问尚未回报');m.conclusion=text;this.save(m);
   }
   m.memoryNotice=this.memory(m);m.end=now();const closed={...m,phase:'closed' as const};this.save(closed);this.verify(closed);
   const disk=JSON.parse(readFileSync(join(this.stateDir,id+'.json'),'utf8')) as Meeting;if(disk.phase!=='closed'||markdown(disk)!==readFileSync(this.file(closed),'utf8'))throw Error('历史回读不一致');Object.assign(m,disk);this.deliverMinutes(m);
  }catch(e){if(!ctrl.signal.aborted){m.phase='close-failed';m.error='收尾未完成，请重试结束会议。'+(e instanceof Error?e.message:'');this.save(m);}}
  finally{if(this.runners.get(id)===ctrl){this.runners.delete(id);this.drafts.delete(id);}}})();return m;
 }
 async suggest(id:string){const m=this.get(id),last=m.rounds.at(-1);if(m.phase!=='open'||!last?.summary||this.runners.has(id))return '';const cached=this.hints.get(id);if(cached?.key===last.id)return cached.value;
  const controller=new AbortController(),value=this.call('advisor','suggest',JSON.stringify({
   topic:m.topic,recent:m.rounds.slice(-6).flatMap(r=>[
    {role:'user',text:r.question.slice(0,1200)},
    {role:'bot',text:(r.summary||minutes(r,m.participants??meetingSeatNames)).slice(0,1200)}
   ])
  }),controller.signal).then(t=>short(t,100)).catch(()=>'');this.hints.set(id,{key:last.id,controller,value});return value;}
 shutdown(){for(const timer of this.reportTimers.values())clearTimeout(timer);this.reportTimers.clear();for(const m of this.rooms.values()){this.clearIdleTimer(m.id);this.stopWork(m);}}
}
