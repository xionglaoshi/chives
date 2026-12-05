import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store/index.js';
import {openingSources,greeting,defaultOpening,readOpeningReply} from '../src/meetings/opening.js';
import {MeetingRooms,markdown,type MeetingCall} from '../src/meetings/room.js';
let data:string;
beforeEach(()=>{data=mkdtempSync(join(tmpdir(),'chives-opening-'));});
afterEach(()=>rmSync(data,{recursive:true,force:true}));
const evidence=[{id:'m0',label:'短期记忆',kind:'memory' as const,text:'订单完成验收，但回款仍待核实。'},{id:'cio0',label:'投研总监 · 回款',kind:'work' as const,text:'投研总监核对了订单交付。'}];
const reply=JSON.stringify({recap:'我们对过交付进度，款项何时到账仍待核实。',question:'今天要不要讨论回款？',refs:['m0','cio0']});
it('combines short memory with signed, completed work in the last seven days and respects database access',()=>{
 const s=Store.open(data),at='2026-12-03T10:00:00Z';
 try{
  mkdirSync(join(data,'user'),{recursive:true});writeFileSync(join(data,'user','recent-memory.md'),'<!-- ceo-recent -->\n- 订单回款仍需核实。\n<!-- /ceo-recent -->');
  const seed=(id:string,bot:string,date:string,mode:'done'|'failed'|'running',hasReply=true)=>{
   s.tasks.create({id,title:id,botId:bot,startedAt:date});
   s.messages.append({id:'u'+id,taskId:id,botId:bot,role:'user',kind:'text',content:'用户待办私信',createdAt:date});
   if(hasReply)s.messages.append({id:'b'+id,taskId:id,botId:bot,role:'bot',kind:'text',content:id,createdAt:date});
   if(mode!=='running')s.tasks.finish(id,mode,date);
  };
  seed('交付进度已核','cio','2026-12-02T10:00:00Z','done');seed('失败','cro',at,'failed');seed('未完','cro',at,'running');seed('空任务','cro',at,'done',false);seed('无权限','analyst',at,'done');seed('旧回复','mmo','2026-11-01T10:00:00Z','done');
  expect(openingSources(data,s,b=>b!=='analyst',at).map(x=>x.text)).toEqual(['订单回款仍需核实。','交付进度已核']);
  expect(openingSources(data,s,b=>b!=='ceo',at)).toEqual([]);
 }finally{s.close();}
});
it('opens once, grounds the proposal, carries it into the first question, and preserves the exact recorded opening',async()=>{
 let welcomes=0,captured='';
 const call:MeetingCall=async(_,stage,p)=>{
  if(stage==='welcome'){welcomes++;expect(p).toContain('# Chives 会议模式管理规范');return reply;}
  if(stage==='plan'){captured=p;return '{"topic":"回款","question":"复核回款","assignments":[]}';}return '已归纳';
 };
 const rooms=new MeetingRooms(data,call,undefined,undefined,undefined,()=>evidence),m=rooms.open();
 expect(m.opening?.greeting).toBe(greeting);expect(greeting).toBe('尊敬的董事长，您好，欢迎来到Chives会议室！今天的会议由我主持，大家会从各自的角度回答您的问题，最终由您形成决策。会后，我会将您的决策分派给合适的员工去执行。这次您想聊点什么？');rooms.read(m.id);rooms.read(m.id);
 await vi.waitFor(()=>expect(rooms.read(m.id).openingPending).toBe(false));
 expect(m.opening?.proposal).toContain('今天要不要讨论回款？');expect(m.rounds).toHaveLength(0);expect(welcomes).toBe(1);
 const opening=structuredClone(m.opening);
 rooms.submit(m.id,'question','就讨论你刚提的','q');await vi.waitFor(()=>expect(m.rounds[0]?.state).toBe('done'));
 expect(captured).toContain(opening!.proposal);rooms.close(m.id);await vi.waitFor(()=>expect(m.phase).toBe('closed'));
 expect(markdown(m)).toContain('## 总经理开场致辞');expect(markdown(m)).toContain(opening!.proposal);
 const restored=new MeetingRooms(data,call,undefined,undefined,undefined,()=>evidence);
 expect(restored.read(m.id).meeting.opening).toEqual(opening);expect(welcomes).toBe(1);
 expect(restored.open().id).not.toBe(m.id);expect(welcomes).toBe(2);
});
it('keeps a usable fallback across quick submission, restart, offline and absent evidence; no invented citations',async()=>{
 let release!:(r:string)=>void;let calls=0;
 const call:MeetingCall=async(_,stage)=>{if(stage==='welcome'){calls++;return new Promise(r=>{release=r;});}return stage==='plan'?'{"topic":"题","question":"题","assignments":[]}':'归纳';};
 const rooms=new MeetingRooms(data,call,undefined,undefined,undefined,()=>evidence),m=rooms.open(),initial=m.opening;
 rooms.submit(m.id,'question','我先问另一件事','q');release(reply);await vi.waitFor(()=>expect(m.rounds[0]?.state).toBe('done'));
 expect(m.opening).toEqual(initial);expect(new MeetingRooms(data,call).open().opening).toEqual(initial);expect(calls).toBe(1);
 expect(readOpeningReply('{"recap":"已结清","question":"还要讨论吗","refs":["invented"]}',evidence)).toBeNull();
 expect(defaultOpening([]).sources).toEqual([]);expect(defaultOpening([]).proposal).toContain('没有足够');
 const path=join(data,'second');const offline=new MeetingRooms(path,async()=>{throw Error('offline');},undefined,undefined,undefined,()=>evidence);
 const other=offline.open();await vi.waitFor(()=>expect(offline.read(other.id).openingPending).toBe(false));expect(other.opening?.proposal).toContain('回款');
});
