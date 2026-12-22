import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {renameSync,mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync,copyFileSync,readdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MeetingRooms,markdown,type MeetingCall} from '../src/meetings/room.js';
import {meetingSeats,type Meeting} from '../src/api/meeting.js';
let data:string;
beforeEach(()=>{data=mkdtempSync(join(tmpdir(),'chives-meet-'));});afterEach(()=>rmSync(data,{recursive:true,force:true}));
const pause=(ms=2)=>new Promise(r=>setTimeout(r,ms));
async function until(test:()=>boolean){for(let i=0;i<600&&!test();i++)await pause();expect(test()).toBe(true);}
function engine(c?:MeetingCall):MeetingCall{return async(b,stage,p,s,onText)=>{
 if(c){const v=await c(b,stage,p,s,onText);if(v)return v;}
 if(stage==='plan')return JSON.stringify({topic:'核验同一数据',question:'比较数据口径',assignments:p.includes('只派主升浪')?[{bot:'wave_fund',task:'复核'}]:[{bot:'wave_fund',task:'梳理并反证'}]});
 if(stage==='vote')return JSON.stringify({vote:['advisor','wave_fund'].includes(b)?'弃权':'赞同',reason:'样本不足'});
 return {research:b+' 的完整发言',receipt:'具名观点摘录',summary:p.includes('原样重新提交')?'请明确比较期间与阈值。':'归纳共识和差异',close:'散会总结原文',suggest:'先核实哪个来源？'}[stage]||'';
};}
it('convenes all permanent seats on opening, routes each round separately and raises hands only after the chair reads a result',async()=>{
 const calls:string[]=[],receipts:string[]=[];let unlock!:()=>void;
 const gateway=engine(async(b,stage,p)=>{calls.push(b+'/'+stage);if(stage==='receipt'&&receipts.length===0){receipts.push(b);await new Promise<void>(r=>{unlock=r;});}return '';});
 const rooms=new MeetingRooms(data,gateway);const m=rooms.open();rooms.invite(m.id,'wave_fund');rooms.submit(m.id,'question','请讨论。','first');rooms.submit(m.id,'question','请讨论。','first');
 await until(()=>!!unlock);expect(m.rounds[0]!.speeches[0]!.state).toBe('ready');unlock();await until(()=>m.rounds[0]!.state==='done');
 expect(m.rounds[0]!.speeches.map(s=>s.state)).toEqual(meetingSeats.filter(b=>b!=='advisor').map(()=>'raised'));rooms.reveal(m.id,'wave_fund');expect(m.rounds[0]!.speeches.find(s=>s.bot==='wave_fund')!.state).toBe('read');
 rooms.submit(m.id,'question','只派主升浪','second');await until(()=>m.rounds[1]!.state==='done');const research=calls.filter(s=>s.endsWith('/research'));
 expect(research.slice(0,-1).sort()).toEqual(meetingSeats.filter(b=>b!=='advisor').map(b=>b+'/research').sort());
 expect(research.at(-1)).toBe('wave_fund/research');
 expect([...meetingSeats]).toEqual(['advisor','wave_fund']);expect(await rooms.suggest(m.id)).toContain('来源');await rooms.suggest(m.id);expect(calls.filter(c=>c.endsWith('/suggest'))).toHaveLength(1);
});
it('keeps the chair out of research even when assigned by the model, and answers directly only when solely mentioned',async()=>{
 const calls:Array<{bot:string;stage:string;prompt:string}>=[];
 const rooms=new MeetingRooms(data,engine(async(bot,stage,prompt)=>{
  calls.push({bot,stage,prompt});
  if(stage==='plan')return JSON.stringify({topic:'讨论',question:'核对',assignments:[{bot:'advisor',task:'发表独立意见'}]});
  return '';
 }));
 try{
  const m=rooms.open();
  rooms.invite(m.id,'wave_fund');
  rooms.submit(m.id,'question','请讨论','discuss');
  await until(()=>m.rounds[0]?.state==='done');
  expect(calls.filter(call=>call.stage==='research').map(call=>call.bot)).toEqual(['wave_fund']);
  const summary=calls.find(call=>call.stage==='summary')!.prompt;
  expect(summary).toContain('具名分歧');
  expect(summary).toContain('"岗位":"主升浪"');
  expect(summary).toContain('wave_fund 的完整发言');

  calls.length=0;
  rooms.submit(m.id,'question','仅请归纳已有记录','recap');
  await until(()=>m.rounds[1]?.state==='done');
  expect(calls.find(call=>call.stage==='summary')!.prompt).toContain('禁止代替参会者独立回答原问题');

  calls.length=0;
  rooms.submit(m.id,'question','＠总顾问：请单独解释','direct');
  await until(()=>m.rounds[2]?.state==='done');
  expect(m.rounds[2]?.speeches).toEqual([]);
  expect(calls.map(call=>[call.bot,call.stage])).toEqual([['advisor','summary']]);
  expect(calls[0]?.prompt).toContain('单独回答原问题');

  calls.length=0;
  rooms.submit(m.id,'question','@总顾问，@主升浪 请讨论','mixed');
  await until(()=>m.rounds[3]?.state==='done');
  expect(calls.filter(call=>call.stage==='research').map(call=>call.bot)).toEqual(['wave_fund']);
  expect(calls.find(call=>call.stage==='summary')!.prompt).toContain('禁止发表主持人的独立投资判断');
 }finally{rooms.shutdown();}
});
it('adds and removes guests while research is running, preserving the round and applying changes to the next',async()=>{
 const members=[{id:'advisor',name:'总顾问',permanent:true},{id:'wave_fund',name:'主升浪',permanent:false},
  {id:'new_fund',name:'新经理',permanent:false}];
 let release!:()=>void;
 const rooms=new MeetingRooms(data,engine(async(bot,stage,prompt)=>{
  if(bot==='wave_fund'&&stage==='research'&&prompt.includes('第一轮问题')){
   await new Promise<void>(resolve=>{release=resolve;});
  }
  return '';
 }),undefined,undefined,undefined,()=>members);
 try{
  const m=rooms.open();
  expect(m.attendees).toEqual(['advisor']);
  expect(()=>rooms.remove(m.id,'advisor')).toThrow();
  rooms.invite(m.id,'wave_fund');
  rooms.submit(m.id,'question','第一轮问题','q1');await until(()=>!!release);
  rooms.invite(m.id,'new_fund');
  rooms.invite(m.id,'new_fund');
  rooms.remove(m.id,'wave_fund');
  expect(rooms.read(m.id).meeting.attendees).toEqual(['advisor','new_fund']);
  expect(m.rounds[0]?.state).toBe('working');
  rooms.submit(m.id,'question','第二轮问题','q2');release();
  await until(()=>m.rounds[1]?.state==='done');
  expect(m.rounds.map(r=>r.speeches.map(s=>s.bot))).toEqual([['wave_fund'],['new_fund']]);
  expect(m.rounds[0]?.speeches[0]?.text).toContain('完整发言');
  expect(m.rounds.every(r=>r.summary==='归纳共识和差异')).toBe(true);
  const restarted=new MeetingRooms(data,engine(),undefined,undefined,undefined,()=>members);
  try{
   expect(restarted.read(m.id).meeting.attendees).toEqual(['advisor','new_fund']);
   expect(markdown(restarted.read(m.id).meeting)).toContain('**主升浪**');
   restarted.invite(m.id,'wave_fund');
   expect(restarted.read(m.id).meeting.attendees).toEqual(['advisor','new_fund','wave_fund']);
  }finally{restarted.shutdown();}
 }finally{rooms.shutdown();}
});
it('tallies all permanent seats, requests a rewrite only above two abstentions and recovers history from Markdown alone',async()=>{
 const voters = [...meetingSeats.filter(bot=>bot!=='advisor'), 'test_fund','test_fund_two'];let abstain=2,advice=0;const roles:string[]=[];
 const rooms=new MeetingRooms(data,engine(async(b,stage,p)=>{if(stage==='vote'){roles.push(b);return JSON.stringify({vote:voters.indexOf(b)<abstain?'弃权':'反对',reason:'本岗理由'});}if(stage==='summary'&&p.includes('原样重新提交'))advice++;return '';}),undefined,undefined,undefined,()=>['advisor',...voters].map(id=>({id,name:id,permanent:true})));
 const m=rooms.open();for(const bot of voters)rooms.invite(m.id,bot);rooms.submit(m.id,'vote','题目一','v1');await until(()=>m.rounds[0]!.state==='done');expect(advice).toBe(0);abstain=3;
 rooms.submit(m.id,'vote','题目二','v2');await until(()=>m.rounds[1]!.state==='done');expect(new Set(roles).size).toBe(voters.length);expect(advice).toBe(1);expect(m.rounds[1]!.summary).toContain('建议改写');
 rooms.close(m.id);await until(()=>m.phase==='closed');const folder=join(data,'user','meetings'),file=readdirSync(folder)[0]!;
 expect(readFileSync(join(folder,file),'utf8')).toBe(markdown(m));expect(rooms.list()[0]!.id).toBe(m.id);
 const tmp=join(data,'restore'),dest=join(tmp,'user','meetings');mkdirSync(dest,{recursive:true});copyFileSync(join(folder,file),join(dest,file));
 const restored=new MeetingRooms(tmp,engine());expect(restored.read(m.id).meeting).toEqual(m);
 writeFileSync(join(dest,file),'partial');restored.read(m.id);expect(readFileSync(join(dest,file),'utf8')).toBe(markdown(m));
 const next=restored.open();expect(next.id).not.toBe(m.id);restored.submit(next.id,'question','另一场','1');expect(restored.read(m.id).meeting.phase).toBe('closed');expect(()=>restored.resume(m.id)).toThrow('会议进行中');restored.shutdown();
});
it('cancels only this room, keeps a failed ballot distinct from abstention and retries only missing results',async()=>{
 let bad=true,cancelled=false;const votes:string[]=[];
 const rooms=new MeetingRooms(data,engine(async(b,stage,p,signal)=>{if(stage==='vote'){votes.push(b);if(b==='wave_fund'&&bad)throw Error('offline');}
 if(stage==='research'){await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{cancelled=true;resolve();},{once:true}));return '迟到回复';}return '';}));
 const m=rooms.open();rooms.invite(m.id,'wave_fund');rooms.submit(m.id,'vote','比较一项指标','v');await until(()=>m.rounds[0]!.state==='failed');
 expect(m.rounds[0]!.speeches.find(s=>s.bot==='wave_fund')!.vote).toBeUndefined();bad=false;rooms.retry(m.id,m.rounds[0]!.id);await until(()=>m.rounds[0]!.state==='done');expect(votes).toHaveLength(meetingSeats.length);expect(votes).not.toContain('advisor');
 rooms.submit(m.id,'question','讨论并中止','q');await until(()=>m.rounds[1]!.speeches.some(s=>s.state==='thinking'));
 rooms.close(m.id);await until(()=>m.phase==='closed');expect(cancelled).toBe(true);expect(m.rounds[1]!.state).toBe('interrupted');expect(markdown(m)).not.toContain('迟到回复');
});
it('does not mark closed when the chair fails; can recover a stopped server and retry finalization',async()=>{
 let first=true;const call=engine(async(_b,stage)=>{if(stage==='close'&&first){first=false;throw Error('offline');}return '';});
 const rooms=new MeetingRooms(data,call);const m=rooms.open();rooms.submit(m.id,'question','已有议题','first');await until(()=>m.rounds[0]?.state==='done');rooms.close(m.id);await until(()=>m.phase==='close-failed');expect(rooms.list()).toEqual([]);
 const restarted=new MeetingRooms(data,call);expect(restarted.open().id).toBe(m.id);restarted.close(m.id);await until(()=>restarted.list().length===1);
 expect(restarted.read(m.id).meeting.conclusion).toBe('散会总结原文');
});
it('passes the current on-disk rules exactly once to all meeting model stages and keeps them out of the transcript',async()=>{
 const root=join(data,'release'),folder=join(root,'presets','meetings'),file=join(folder,'会议模式管理规范.md');
 mkdirSync(folder,{recursive:true});
 const v1='# 会议规则（隔离测试甲）',v2='# 会议规则（隔离测试乙）';
 writeFileSync(file,v1);
 const calls:{bot:string;stage:string;prompt:string}[]=[];
 const rooms=new MeetingRooms(data,engine(async(bot,stage,prompt)=>{
   calls.push({bot,stage,prompt});
   if(stage==='plan'&&calls.length===1)writeFileSync(file,v2);
   return '';
 }),undefined,undefined,root);
 const m=rooms.open();rooms.invite(m.id,'wave_fund');
 rooms.submit(m.id,'question','核实两项资料','q');await until(()=>m.rounds[0]?.state==='done');
 await rooms.suggest(m.id);
 rooms.submit(m.id,'vote','是否赞同这个表述？','v');await until(()=>m.rounds[1]?.state==='done');
 rooms.close(m.id);await until(()=>m.phase==='closed');
 expect(new Set(calls.map(c=>c.stage))).toEqual(new Set(['plan','research','receipt','summary','vote','close','suggest']));
 expect(new Set(calls.map(c=>c.bot))).toEqual(new Set(meetingSeats));
 for(const [i,c] of calls.entries()){
   const rules=i===0?v1:v2;
   expect(c.prompt.startsWith(rules+'\n\n【本次会议任务】\n')).toBe(true);
   expect(c.prompt.split(rules)).toHaveLength(2);
   if(i)expect(c.prompt).not.toContain(v1);
 }
 expect(markdown(m)).not.toContain('隔离测试');
});
it('reports a missing or blank policy without calling a model, and accepts a repaired file on retry',async()=>{
 const folder=join(data,'presets','meetings'),file=join(folder,'会议模式管理规范.md');
 let n=0;const rooms=new MeetingRooms(data,engine(async()=>{n++;return '';}),undefined,undefined,data);
 const m=rooms.open();rooms.submit(m.id,'question','请主持讨论','q');
 const r=m.rounds[0]!;await until(()=>r.state==='failed');
 expect(r.error).toContain('无法读取会议模式管理规范');expect(n).toBe(0);
 mkdirSync(folder,{recursive:true});writeFileSync(file,'   \n');rooms.retry(m.id,r.id);
 await until(()=>r.state==='failed');expect(n).toBe(0);
 writeFileSync(file,'# 修复后的会议规范');rooms.retry(m.id,r.id);
 await until(()=>r.state==='done');expect(n).toBeGreaterThan(0);
});

it('closes one hour after the latest accepted user message, even after a restart',async()=>{
 vi.useFakeTimers();
 const rooms=new MeetingRooms(data,engine());
 let restarted:MeetingRooms|undefined;
 try{
  const m=rooms.open();
  await vi.advanceTimersByTimeAsync(59*60_000);
  rooms.submit(m.id,'question','继续讨论','next');
  await vi.advanceTimersByTimeAsync(59*60_000);
  expect(m.phase).toBe('open');
  rooms.submit(m.id,'question','继续讨论','next');
  rooms.shutdown();
  restarted=new MeetingRooms(data,engine());
  await vi.advanceTimersByTimeAsync(59_999);
  expect(restarted.read(m.id).meeting.phase).toBe('open');
  await vi.advanceTimersByTimeAsync(1);
  const closed=restarted.read(m.id).meeting;
  expect(closed.phase).toBe('closed');
  expect(closed.closeReason).toContain('一小时');
  expect(closed.conclusion).toBe('散会总结原文');
 }finally{
  restarted?.shutdown();
  rooms.shutdown();
  vi.useRealTimers();
 }
});

it('continues an archived meeting with the same id and retains earlier summaries',async()=>{
 const rooms=new MeetingRooms(data,engine());
 try{
  const m=rooms.open();
  rooms.submit(m.id,'question','第一次讨论','first');
  await until(()=>m.rounds[0]?.state==='done');
  rooms.close(m.id);
  await until(()=>m.phase==='closed');
  const resumed=rooms.resume(m.id);
  expect(resumed.id).toBe(m.id);
  expect(resumed.phase).toBe('closed');
  expect(rooms.list()[0]?.id).toBe(m.id);
  expect(rooms.resume(m.id).pastClosings??[]).toHaveLength(0);
  expect(()=>rooms.submit(m.id,'question','  ','blank',[],true)).toThrow();
  expect(m.phase).toBe('closed');
  rooms.submit(m.id,'question','接着讨论','second',[],true);
  expect(m.pastClosings?.[0]?.conclusion).toBe('散会总结原文');
  await until(()=>m.rounds[1]?.state==='done');
  rooms.close(m.id);
  await until(()=>m.phase==='closed');
  expect(rooms.read(m.id).meeting.rounds.map(r=>r.question)).toEqual(['第一次讨论','接着讨论']);
 }finally{rooms.shutdown();}
});

it('never saves, summarizes or remembers a silent visit, and never invokes a model for its opening',async()=>{
 vi.useFakeTimers();
 const memory=vi.fn(()=>''),stages:string[]=[];
 const rooms=new MeetingRooms(data,async(_,stage)=>{stages.push(stage);return '';},memory);
 try{
  const a=rooms.open(),b=rooms.open();
  expect(a.id).not.toBe(b.id);expect(()=>rooms.submit(a.id,'vote','  ','q')).toThrow();
  expect(rooms.close(a.id)).toBeNull();expect(()=>rooms.read(a.id)).toThrow();expect(rooms.discard(a.id)).toBe(false);
  await vi.advanceTimersByTimeAsync(3600000);
  expect(()=>rooms.read(b.id)).toThrow();
  expect(stages).toEqual([]);expect(memory).not.toHaveBeenCalled();expect(rooms.list()).toEqual([]);
  expect(existsSync(join(data,'meeting-state'))).toBe(false);expect(existsSync(join(data,'user','meetings'))).toBe(false);
 }finally{rooms.shutdown();vi.useRealTimers();}
});
it('cleans only verified empty legacy files and recovers a valid archive when its state copy was empty',async()=>{
 const rooms=new MeetingRooms(data,engine());const empty=structuredClone(rooms.open());
 const valid=rooms.open();rooms.submit(valid.id,'question','真实历史','a');await until(()=>valid.rounds[0]?.state==='done');
 rooms.close(valid.id);await until(()=>valid.phase==='closed');rooms.shutdown();
 const path=(m:Meeting)=>join(data,'meeting-state',m.id+'.json'),md=(m:Meeting)=>join(data,'user','meetings',new Date(m.at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})+'-'+m.id+'.md');
 const good=readFileSync(md(valid));
 writeFileSync(path(valid),JSON.stringify({...valid,rounds:[],topic:'等待第一个议题'}));
 empty.phase='closed';empty.conclusion='从别场误引的意见';writeFileSync(path(empty),JSON.stringify(empty));writeFileSync(md(empty),markdown(empty));
 const archivedOnly={...empty,id:'dddddddd-0000-4000-8000-000000000000'};writeFileSync(md(archivedOnly),markdown(archivedOnly));
 const live={...empty,id:'eeeeeeee-0000-4000-8000-000000000000',phase:'open' as const};writeFileSync(path(live),JSON.stringify(live));writeFileSync(md(live),markdown(live));
 const restored=new MeetingRooms(data,engine());try{
  expect(restored.list().map(m=>m.id)).toEqual([valid.id]);expect(restored.read(valid.id).meeting.rounds).toHaveLength(1);
  expect(readFileSync(md(valid))).toEqual(good);for(const m of [empty,archivedOnly,live]){expect(existsSync(md(m))).toBe(false);expect(existsSync(path(m))).toBe(false);}
 }finally{restored.shutdown();}
});
it('starts at the first submission, prevents a second preview from mixing topics, and closes only the addressed room',async()=>{
 vi.useFakeTimers();const closes:string[]=[];
 const rooms=new MeetingRooms(data,engine(async(_,stage,p)=>{if(stage==='close')closes.push(p);return ''; }));
 try{
  const a=rooms.open(),b=rooms.open();await vi.advanceTimersByTimeAsync(45*60000);
  rooms.submit(a.id,'question','甲场独有的发言','a');await vi.advanceTimersByTimeAsync(1);
  expect(a.at).toBe(a.rounds[0]!.at);expect(rooms.discard(a.id)).toBe(false);
  expect(()=>rooms.submit(b.id,'vote','乙场独有的发言','b')).toThrow('另一场会议');
  rooms.close(a.id);await vi.advanceTimersByTimeAsync(1);
  rooms.submit(b.id,'vote','乙场独有的发言','b');await vi.advanceTimersByTimeAsync(3600000);
  expect(closes).toHaveLength(2);expect(closes[1]).toContain(b.id);expect(closes[1]).toContain('乙场独有的发言');expect(closes[1]).not.toContain('甲场独有的发言');
  expect(rooms.read(a.id).meeting.closeReason).toBeUndefined();expect(rooms.read(b.id).meeting.closeReason).toContain('一小时');
  const before=readFileSync(join(data,'meeting-state',a.id+'.json'));rooms.resume(a.id);await vi.advanceTimersByTimeAsync(3600000);
  expect(readFileSync(join(data,'meeting-state',a.id+'.json'))).toEqual(before);expect(closes).toHaveLength(2);
 }finally{rooms.shutdown();vi.useRealTimers();}
});

it('restricts explicit mentions even on the opening round and routes ballots only to managers',async()=>{
 const rooms=new MeetingRooms(data,engine()),m=rooms.open();
 rooms.invite(m.id,'wave_fund');
 for(const [i,q] of ['@主升浪 看数据','@总顾问 请归纳','@总顾问 @主升浪 请讨论','@主升浪 投票'].entries()){
  rooms.submit(m.id,i===3?'vote':'question',q,'target-'+i);
  await until(()=>m.rounds[i]!.state==='done');
 }
 expect(m.rounds.map(r=>r.speeches.map(s=>s.bot))).toEqual([['wave_fund'],[],['wave_fund'],meetingSeats.filter(bot=>bot!=='advisor')]);
});

it('dates new minutes in Beijing and reopens old UTC filenames without duplicating them',async()=>{
 const rooms=new MeetingRooms(data,engine());
 vi.useFakeTimers({toFake:['Date']});
 try{
 vi.setSystemTime(new Date('2026-12-20T15:59:00.000Z'));
 const m=rooms.open();
 vi.setSystemTime(new Date('2026-12-20T16:01:00.000Z'));
 rooms.submit(m.id,'question','跨日测试','midnight');
 expect(m.at).toBe('2026-12-20T16:01:00.000Z');
 await until(()=>m.rounds[0]?.state==='done');
 rooms.close(m.id);await until(()=>m.phase==='closed');rooms.shutdown();
 const dir=join(data,'user','meetings'),current='2026-12-21-'+m.id+'.md',old='2026-12-20-'+m.id+'.md';
 expect(readdirSync(dir)).toEqual([current]);
 renameSync(join(dir,current),join(dir,old));
 const restored=new MeetingRooms(data,engine());
 try{
  expect(restored.read(m.id).meeting.phase).toBe('closed');
  expect(readdirSync(dir)).toEqual([old]);
 }finally{restored.shutdown();}
 }finally{rooms.shutdown();vi.useRealTimers();}
});

it('scopes file paths to the chair plan and summary, never research or receipts',async()=>{
 const material='uploads/20261221/local-only.xlsx';
 const granted:string[]=[];
 const leaked:string[]=[];
 const reply=engine();
 const rooms=new MeetingRooms(data,async(b,stage,prompt,signal,onText,files)=>{
   if(files?.includes(material))granted.push(b+'/'+stage);
   if(prompt.includes(material))leaked.push(stage);
   return reply(b,stage,prompt,signal,onText);
 });
 try{
   const room=rooms.open();
   rooms.invite(room.id,'wave_fund');
   rooms.submit(room.id,'question','请讨论。','first',[material]);
   await until(()=>room.rounds[0]?.state==='done');
   expect(granted).toEqual(['advisor/plan','advisor/summary']);
   expect(leaked).toEqual([]);
 }finally{rooms.shutdown();}
});
