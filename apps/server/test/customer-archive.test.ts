import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {AddressInfo} from 'node:net';
import {it,expect,vi} from 'vitest';
import {createApp} from '../src/app.js';
import {loadConfig} from '../src/config.js';
import type {HarnessDriver} from '../src/harness/types.js';
import {FakeDriver} from '../src/harness/fake.js';
import {ArchiveMemory} from '../src/settings/archive-memory.js';
import {CustomerReviewer} from '../src/settings/customer-review.js';
import {installWaveFund} from './fixtures/install-wave-fund.js';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const temp=()=>mkdtempSync(join(process.env.CHIVES_TEST_DIR??tmpdir(),'ceo-'));
function config(data:string){return {...loadConfig({CHIVES_REPO_ROOT:root,CHIVES_DATA_DIR:data}),repoRoot:root,botsDir:join(root,'bots'),dataDir:data,dshHome:join(data,'dsh'),port:0,harness:'fake' as const};}
const header={'Content-Type':'application/json','X-Chives-Kernel-Manager':'local'};
const ids=['advisor'];
it('reads all three current documents on explicit full archive requests and registers the silent daily task',async()=>{
  const dir=temp();
  const driver:HarnessDriver=new FakeDriver();
  const captured=new Map<string,string>();
  driver.prompt=async(bot,session,prompt,sink)=>{captured.set(bot.id,prompt);sink({type:'message',text:'收到。'});return {stopReason:'end_turn'};};
  const app=createApp({config:config(dir),driver,startSchedulers:false});
  try{
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const url='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
    app.store.settings.set('ceo.archive.daily.enabled',false);
    const tasks=await fetch(url+'/api/settings/tasks').then(r=>r.json());
    expect(tasks.filter((t:{kind:string})=>t.kind==='archive')).toMatchObject([{botId:'advisor',id:'ceo-daily',enabled:true}]);
    for(const method of ['PATCH','DELETE']){
      const res=await fetch(url+'/api/settings/tasks/archive/ceo-daily',{method,headers:header,...(method==='PATCH'?{body:'{"enabled":false}'}:{})});
      expect(res.status).toBe(403);
    }
    for(const pass of [1,2]){
      const source={source_id:'ctx'+pass,origin:'dialogue',effective_at:new Date().toISOString(),evidence:{session:'已核实测试来源'+pass},
        decisions:{financial_statement_skill:{old:pass===1?null:1,value:pass,decision:'applied',reason:'测试理由'+pass,refs:['session']}}};
      execFileSync(process.env.CALENDAR_PYTHON??(process.platform==='win32'?'python':'python3'),[join(root,'scripts/user_archive.py'),'--data',dir,'apply'],{input:JSON.stringify(source)});
      appendFileSync(join(dir,'user/user-index.md'),'\n最新索引'+pass);
      writeFileSync(join(dir,'user/recent-memory.md'),'最新短记'+pass);
      for(const id of ids){
        await app.orchestrator.submitMessage(id,'全面核对我的档案 '+pass);
        await vi.waitFor(()=>expect(app.store.tasks.latestForBot(id)?.status).toBe('done'));
        const prompt=captured.get(id)??'';
        for(const mark of ['测试理由'+pass,'最新索引'+pass,'最新短记'+pass])expect(prompt).toContain(mark);
      }
    }
  }finally{app.sse.closeAll();await new Promise<void>(r=>app.server.close(()=>r()));await app.close();rmSync(dir,{recursive:true,force:true});}
});
it('advances the Shanghai checkpoint only after publication and catches up missed days including weekends',async()=>{
  const dir=temp(),app=createApp({config:config(dir),startSchedulers:false});
  let clock=new Date('2026-11-28T00:01:00+08:00');
  try{
    const seen:string[]=[];
    const reviewer=new CustomerReviewer(dir,root,async prompt=>{
      const pkg=JSON.parse(prompt.split('资料包（JSON）\n').at(-1)!);
      seen.push(pkg.document.day);
      return JSON.stringify({overview:'无新的有据事项',attributes:[],recent:[],longTerm:[],preferences:[]});
    });
    const task=new ArchiveMemory(app.store,reviewer,app.memory,()=>({enabled:true,portfolio:true,roles:ids.map(id=>({id,role:id}))}),async()=>({}),()=>clock);
    await task.tick();expect(task.status().through).toBe('2026-11-27');
    clock=new Date('2026-12-01T00:01:00+08:00');
    await task.tick();await task.tick();
    expect(seen).toEqual(['2026-11-27','2026-11-28','2026-11-29','2026-11-30']);
    expect(task.status().through).toBe('2026-11-30');
    const report=JSON.parse(readFileSync(join(dir,'user-archive-state/2026-11-30-report.json'),'utf8'));
    expect(report.report).toContain('无新的有据事项');
    expect(app.store.notifications.countForBotSince('advisor','2026-11-27')).toBe(0);
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});
it('retains P0 when both a new survey and a stated fact conflict, preserving their reasons',async()=>{
  const dir=temp(),app=createApp({config:config(dir),startSchedulers:false});
  try{
    const reviewer=new CustomerReviewer(dir,root,async()=>''),evidence={first:{role:'user',message:'1'},second:{role:'user',message:'2'}};
    const at='2026-11-20T08:00:00Z',id='A01',refs=['first','second'];
    const review={overview:'核验',attributes:[{id,value:4,reason:'两次独立核验',refs,verifiedBehavior:true}],recent:[],preferences:[],longTerm:[],retire:[],resolved:[],staff:[]};
    reviewer.publish({id:'daily-evidence',at,kind:'daily',evidence,review});
    const fields=reviewer.dictionary(),all=Object.fromEntries(fields.flatMap(f=>[1,2].map(n=>[f.id+'-'+n,{selected:'确定',note:''}])));
    reviewer.publish({id:'intake-later',at:'2026-11-24T08:00:00Z',kind:'intake',evidence:all,document:{survey:'ceo-interview.v1'},review:{...review,attributes:fields.map(f=>({id:f.id,value:f.id==='A01'?8:null,refs:[f.id+'-1',f.id+'-2'],reason:'问卷依据'}))}});
    reviewer.publish({id:'daily-stated',at:'2026-11-25T08:00:00Z',kind:'daily',evidence,review:{...review,attributes:[{id,value:9,reason:'本人说法',refs,explicitFact:true}]}});
    expect(JSON.parse(readFileSync(join(dir,'user/attributes/values.json'),'utf8')).financial_statement_skill).toBe(4);
    const finding=JSON.parse(readFileSync(join(dir,'user/reviews/interview-result.json'),'utf8')).findings[0];
    expect(finding.status).toBe('待核实');expect(finding.reason).toContain('P0');
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});
it('publishes a fund manager proposal only when the customer confirms it in the advisor chat',async()=>{
  const dir=temp();
  installWaveFund(dir,root);
  const app=createApp({config:config(dir),startSchedulers:false});
  try{
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const base='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
    async function propose(botId:string){
      const at=new Date().toISOString();
      const task=app.store.tasks.create({botId,startedAt:at});
      const quote='请以后先给我两句结论';
      app.store.messages.append({id:task.id+'-customer',botId,taskId:task.id,role:'user',kind:'text',content:quote,createdAt:at});
      const token=app.sessions.issue({botId,taskId:task.id,depth:0});
      const res=await fetch(base+'/api/internal/user/propose-note',{method:'POST',headers:{...header,authorization:'Bearer '+token},body:JSON.stringify({destination:'preferences',quote,text:'先给两句结论',reason:'本人明确的长期沟通要求'})});
      return {task,res,at};
    }
    const audit=vi.spyOn(app.orchestrator,'reviewCustomerArchive').mockResolvedValue(JSON.stringify({approve:true,reason:'本人原话支持'}));
    const request=await propose('wave_fund');expect(request.res.status).toBe(200);
    const proposal=await request.res.json();
    expect(proposal).toMatchObject({status:'awaiting_ceo_confirmation',pr:expect.any(String)});
    expect(audit).toHaveBeenCalledOnce();
    const confirmation='确认更新客户档案 '+proposal.pr;
    const file=join(dir,'user/preferences/instructions.md');
    expect(readFileSync(file,'utf8')).not.toContain('两句结论');
    app.store.tasks.finish(request.task.id,'done',request.at);
    const denied=await app.orchestrator.submitMessage('wave_fund',confirmation);
    await vi.waitFor(()=>expect(app.store.tasks.get(denied.taskId)?.status).toBe('done'));
    expect(readFileSync(file,'utf8')).not.toContain('两句结论');
    await app.orchestrator.submitMessage('advisor',confirmation);
    await vi.waitFor(()=>expect(readFileSync(file,'utf8')).toContain('P1 本人对话二次确认'));
    expect(readFileSync(join(dir,'user/user-index.md'),'utf8')).toContain('先给两句结论');
    expect(app.store.settings.get('ceo.pr.result/'+proposal.pr)).toMatchObject({author:'wave_fund',executor:'advisor',status:'merged'});
  }finally{app.sse.closeAll();await new Promise<void>(r=>app.server.close(()=>r()));await app.close();rmSync(dir,{recursive:true,force:true});}
});

it('reuses a live archive, sends changed files, and refreshes after resume or context pressure',async()=>{
  const dir=temp(),driver:HarnessDriver=new FakeDriver();
  const prompts:string[]=[];
  let live=false,used=100;
  const size=10000;
  let reply="收到。";
  driver.ensureSession=async(_bot,_task,options)=>{
    if(live)options?.onLiveSession?.();
    return 'same-session-id';
  };
  driver.prompt=async(_bot,_session,prompt,sink)=>{
    prompts.push(prompt);
    sink({type:'usage',used,size});
    sink({type:'message',text:reply});
    return {stopReason:'end_turn'};
  };
  const app=createApp({config:config(dir),driver,startSchedulers:false});
  const ask=async()=>{
    await app.orchestrator.submitMessage('advisor','完整核对我的档案');
    await vi.waitFor(()=>expect(app.store.tasks.latestForBot('advisor')?.status).toBe('done'));
    return prompts.at(-1)!;
  };
  try{
    expect(await ask()).toContain('attributes/values.json');
    live=true;
    expect(await ask()).toBe('完整核对我的档案');
    writeFileSync(join(dir,'user/recent-memory.md'),'新近期事项');
    const changed=await ask();
    expect(changed).toContain('新近期事项');
    expect(changed).not.toContain('attributes/values.json');
    expect(changed).not.toContain('user-index.md');
    live=false;
    expect(await ask()).toContain('attributes/values.json');
    live=true;
    used=6000;
    await ask();
    expect(await ask()).toContain('attributes/values.json');
    used=100;
    await ask();
    reply="需要重新加载客户档案：recent-memory.md";
    await ask();
    reply="收到。";
    expect(await ask()).toContain("attributes/values.json");
    used=0;
    await ask();
    expect(await ask()).toContain('attributes/values.json');
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});

it('collects prior-day evidence and old reasons, publishes all three files, and closes only with evidence',async()=>{
  const dir=temp(),app=createApp({config:config(dir),startSchedulers:false});
  const clock=new Date('2026-11-28T00:01:00+08:00');
  try{
    const stamp='2026-11-15T12:00:00.000Z';
    const reviewer=new CustomerReviewer(dir,root,async prompt=>{
      const input=JSON.parse(prompt.split('资料包（JSON）\n').at(-1)!);
      expect(input.evidence.history.carryForward).toBe(true);
      expect(input.evidence.today.role).toBe('user');
      expect(input.document.priorAttributes).toEqual(expect.arrayContaining([expect.objectContaining({reason:expect.stringContaining('旧依据'),new_value:'11'})]));
      expect(input.document.recent['daily-old:0'].text).toBe('等待结案的旧事项');
      return JSON.stringify({overview:'更新仓位上限，等待行业上限补证',attributes:[
        {id:'A17',value:13,reason:'跨日核对客户明确确认',refs:['history','today'],explicitFact:true},
        {id:'A18',value:null,reason:'缺行业上限',refs:['today']}
      ],recent:[{text:'跟进下一期财报',refs:['today']}],preferences:[],longTerm:[],
      closures:[{id:'daily-old:0',text:'客户确认完成',refs:['today']}]});
    });
    for(const [id,createdAt] of [['history','2026-11-25T04:00:00Z'],['today','2026-11-27T04:00:00Z']]){
      const task=app.store.tasks.create({botId:'advisor',startedAt:createdAt});
      app.store.messages.append({id,botId:'advisor',taskId:task.id,role:'user',kind:'text',content:'确认仓位上限与事项进度',createdAt});
    }
    const empty={overview:'整理',attributes:[],recent:[],preferences:[],longTerm:[],staff:[],resolved:[],retire:[]};
    reviewer.publish({id:'daily-old',kind:'daily',at:stamp,evidence:{old:{role:'user',message:'old'}},
      review:{...empty,attributes:[{id:'A17',value:11,reason:'旧依据',refs:['old'],explicitFact:true}],
        recent:[{text:'等待结案的旧事项',refs:['old']}]}});
    reviewer.publish({id:'daily-intermediate',kind:'daily',at:'2026-11-25T12:00:00Z',evidence:{},review:empty});
    const read=(name:string)=>readFileSync(join(dir,'user',name),'utf8');
    expect(read('recent-memory.md')).toContain('等待结案的旧事项');
    const task=new ArchiveMemory(app.store,reviewer,app.memory,()=>({enabled:true,portfolio:true,roles:[{id:'advisor',role:'总顾问'}]}),async()=>({}),()=>clock);
    await task.tick();
    expect(task.status().through).toBe('2026-11-27');
    expect(JSON.parse(read('attributes/values.json')).max_single_position_pct).toBe(13);
    expect(read('recent-memory.md')).toContain('跟进下一期财报');
    expect(read('recent-memory.md')).not.toContain('等待结案的旧事项');
    expect(read('user-index.md')).toContain('13');
    expect(read('user-index.md')).toContain('缺行业上限');
    expect(read('user-index.md')).toContain('sources/daily-2026-11-27-0-facts.json');
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});

it('submits a readable interview attachment and the preset to one visible advisor task, with a retriable archive receipt',async()=>{
  const dir=temp();
  const driver=new FakeDriver();
  let allowCompletion!:()=>void;
  const waiting=new Promise<void>(done=>{allowCompletion=done;});
  let attempt=0;
  let modelPrompt='';
  driver.prompt=async(bot,_session,prompt,sink)=>{
    expect(bot.id).toBe('advisor');
    modelPrompt=prompt;
    await waiting;
    if(++attempt===1)throw Error('模拟模型离线');
    const {dictionary}=JSON.parse(prompt.split('资料包（JSON）\n').at(-1)!);
    const review={overview:'按访谈逐项复核',preferences:[],recent:[],longTerm:[],
      attributes:dictionary.map(({id}:{id:string})=>({id,value:null,reason:'需要核对记录。',refs:[id+'-1',id+'-2']}))};
    sink({type:'message',text:JSON.stringify(review)});
    return {stopReason:'end_turn'};
  };
  const app=createApp({config:config(dir),driver,startSchedulers:false});
  try{
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const url='http://127.0.0.1:'+(app.server.address() as AddressInfo).port+'/api/settings/desk/';
    const post=(path:string,payload:unknown)=>fetch(url+path,{method:'POST',headers:header,body:JSON.stringify(payload)});
    const {draft,questions}=await fetch(url+'interview',{headers:header}).then(r=>r.json());
    const answers=Object.fromEntries(questions.map((q:{id:string})=>[q.id,{choice:0,note:'我选择第一项。'}]));
    const {revision}=await (await post('interview-draft',{...draft,answers,selfDescription:'关注未来三年',materials:[{name:'补充说明',text:'用于核实'}]})).json();
    const accepted=await post('interview-submit',{revision});
    expect(accepted.status).toBe(202);
    const receipt=await accepted.json();
    expect(await (await post('interview-submit',{revision})).json()).toEqual(receipt);
    const {taskId,messageId}=receipt;
    const message=app.store.messages.get(messageId)!;
    expect(message).toMatchObject({taskId,botId:'advisor',role:'user'});
    const attachment=(message.meta!.attachments as {path:string;name:string}[])[0]!;
    const markdown=readFileSync(join(dir,'bots/advisor/workspace',attachment.path),'utf8');
    expect(attachment.name).toBe('客户访谈答卷.md');
    expect(markdown.match(/^### /gm)).toHaveLength(78);
    for(const text of [questions[0].title,questions.at(-1).options[0],'- [x]','- [ ]','客户补充','关注未来三年','用于核实'])expect(markdown).toContain(text);
    const preset=readFileSync(join(root,'presets/style-assessment/问卷提交委托.md'),'utf8').trim();
    expect(message.content).toBe(preset);
    expect(app.store.tasks.get(taskId)?.status).toBe('running');
    await vi.waitFor(()=>expect(modelPrompt).toContain(markdown));
    expect(modelPrompt).toContain(preset);
    allowCompletion();
    await vi.waitFor(()=>expect(app.store.tasks.get(taskId)?.status).toBe('failed'));
    await app.orchestrator.retryTask(taskId);
    await vi.waitFor(()=>expect(app.store.tasks.get(taskId)?.status).toBe('done'),{timeout:5000});
    const messages=app.store.messages.listByTask(taskId);
    expect(messages.filter(m=>m.role==='user')).toHaveLength(1);
    expect(messages.filter(m=>m.role==='bot').at(-1)?.content).toContain('待核实（37 项）');
    expect(JSON.parse(readFileSync(join(dir,'user/reviews/interview-result.json'),'utf8')).revision).toBe('intake-'+revision);
    expect(await (await post('interview-submit',{revision})).json()).toEqual(receipt);
  }finally{
    allowCompletion();app.sse.closeAll();await new Promise<void>(r=>app.server.close(()=>r()));
    await app.close();rmSync(dir,{recursive:true,force:true});
  }
});

it('submits original supplement files, classifies each, and publishes only decisions citing new relevant evidence',async()=>{
  const dir=temp(),driver=new FakeDriver();
  const noteText='我连续两年核对了年报的来源，逐期标注了营业收入和净利润。';
  let classifyCalls=0,reviewCalls=0,classifiedPrompt='';
  driver.prompt=async(_bot,_session,prompt,sink)=>{
    if(prompt.includes('先完成逐文件辨认')){
      classifyCalls++;classifiedPrompt=prompt;
      const inputs=JSON.parse(prompt.slice(prompt.lastIndexOf('\n\n[')+2));
      sink({type:'message',text:JSON.stringify({files:inputs.map((f:{id:string;text:string})=>({
        id:f.id,type:f.text.includes('年报')?'研究笔记':'食谱',relevant:f.text.includes('年报'),
        relation:f.text.includes('年报')?'本人核对年报的研究习惯':'与投资档案无关',quote:f.text.includes('年报')?'年报':'',
      }))})});
    }else{
      if(!prompt.includes('资料包（JSON）\n')){sink({type:'message',text:'隔离测试任务小结'});return {stopReason:'end_turn'};}
      reviewCalls++;
      const {dictionary,evidence}=JSON.parse(prompt.split('资料包（JSON）\n').at(-1)!);
      if(reviewCalls===2)expect(evidence.M1).toMatchObject({name:'研究笔记.txt',text:noteText,path:expect.stringContaining('uploads/')});
      sink({type:'message',text:JSON.stringify({overview:'复核客户证据。',attributes:dictionary.map(({id}:{id:string})=>({
        id,value:reviewCalls===2&&id==='A01'?2:null,reason:reviewCalls===1?'初评依据':'本批复核',refs:[id+'-1',id+'-2',...(reviewCalls===2&&id==='A01'?['M1']:[])],
      })),preferences:[],recent:[{text:reviewCalls===1?'原有近期约定':'跟进年报',refs:reviewCalls===1?['P02-1']:['M1']}],longTerm:[]})});
    }
    return {stopReason:'end_turn'};
  };
  const app=createApp({config:config(dir),driver,startSchedulers:false});
  try{
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const base='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
    const desk=base+'/api/settings/desk/';
    const post=(section:string,body:unknown)=>fetch(desk+section,{method:'POST',headers:header,body:JSON.stringify(body)});
    const {draft,questions}=await fetch(desk+'interview',{headers:header}).then(r=>r.json());
    const answers=Object.fromEntries(questions.map((q:{id:string})=>[q.id,{choice:0}]));
    const saved=await (await post('interview-draft',{...draft,answers})).json();
    const initial=await (await post('interview-submit',saved)).json();
    await vi.waitFor(()=>expect(app.store.tasks.get(initial.taskId)?.status).toBe('done'),{timeout:5000});
    const file=join(dir,'user/reviews/interview-result.json');
    const initialProfile=JSON.parse(readFileSync(file,'utf8'));
    const upload=async(name:string,body:string|Buffer)=>{
      const r=await fetch(base+'/api/bots/advisor/uploads',{method:'POST',headers:{'X-File-Name':encodeURIComponent(name)},body});
      expect(r.status).toBe(200);return {name,path:(await r.json()).path};
    };
    const raw=Buffer.from('\uFEFF'+noteText,'utf16le');
    const note=await upload('研究笔记.txt',raw),recipe=await upload('菜单.txt','蛋炒饭');
    const request={revision:initialProfile.updated,attachments:[note,recipe]};
    const accepted=await post('supplement-submit',request);
    expect(accepted.status).toBe(202);
    const receipt=await accepted.json();
    await vi.waitFor(()=>expect(app.store.tasks.get(receipt.taskId)?.status).toBe('done'),{timeout:5000});
    expect(await (await post('supplement-submit',request)).json()).toEqual(receipt);
    const user=app.store.messages.get(receipt.messageId)!;
    expect(user.content).toBe(readFileSync(join(root,'presets/style-assessment/补充资料委托.md'),'utf8').trim());
    expect(user.meta?.attachments).toMatchObject([note,recipe]);
    expect(readFileSync(join(dir,'bots/advisor/workspace',note.path))).toEqual(raw);
    expect(classifiedPrompt).toContain(note.path);expect(classifiedPrompt).toContain(noteText);
    const answer=app.store.messages.listByTask(receipt.taskId).at(-1)!.content;
    expect(answer).toContain('研究笔记.txt（研究笔记）');expect(answer).toContain('菜单.txt（食谱）');
    expect(answer).toContain('其他 Bot 如何使用');expect(answer).toContain('附注页码');
    const archived=JSON.parse(readFileSync(file,'utf8'));
    expect(archived.revision).not.toBe(initialProfile.revision);
    expect(archived.findings[0].reason).toContain('本批复核');
    expect(JSON.parse(readFileSync(join(dir,'user/attributes/values.json'),'utf8')).financial_statement_skill).toBe(2);
    expect(archived.findings.slice(1)).toEqual(initialProfile.findings.slice(1));
    expect(archived.document.materials).toMatchObject([{name:note.name,path:note.path,type:'研究笔记'}]);
    expect(archived.recent.map((n:{text:string})=>n.text)).toEqual(['原有近期约定','跟进年报']);
    const unrelated=await (await post('supplement-submit',{revision:archived.updated,attachments:[recipe]})).json();
    await vi.waitFor(()=>expect(app.store.tasks.get(unrelated.taskId)?.status).toBe('done'));
    expect(app.store.messages.listByTask(unrelated.taskId).at(-1)?.content).toContain('没有可用于更新');
    expect(JSON.parse(readFileSync(file,'utf8'))).toEqual(archived);
    expect(classifyCalls).toBe(2);expect(reviewCalls).toBe(2);
    const revised=await upload(note.name,'本人第二次核对年报，补交了说明。');
    const next=await (await post('supplement-submit',{revision:archived.updated,attachments:[revised]})).json();
    await vi.waitFor(()=>expect(app.store.tasks.get(next.taskId)?.status).toBe('done'),{timeout:5000});
    const later=JSON.parse(readFileSync(file,'utf8'));
    expect(later.document.materials).toMatchObject([{name:note.name,path:note.path},{name:note.name,path:revised.path}]);
    expect(later.findings).toEqual(archived.findings); // All proposed decisions omit the new reference M2.
    expect(app.store.messages.listByTask(next.taskId).at(-1)?.content).not.toContain('其他 Bot 如何使用');
  }finally{
    app.sse.closeAll();await new Promise<void>(r=>app.server.close(()=>r()));
    await app.close();rmSync(dir,{recursive:true,force:true});
  }
});

it('normalizes daily topic punctuation and retries with the exact invalid reference fields', async()=>{
  const dir=temp();
  const prompts:string[]=[];
  const reviewer=new CustomerReviewer(dir,root,async prompt=>{
    prompts.push(prompt);
    const refs=[prompts.length===1?'old-task-id':'message-1'];
    return JSON.stringify({overview:'核对完成',attributes:[],recent:[],preferences:[],
      longTerm:[{category:'研究委托',title:'估值、仓位：跟踪',text:'继续跟踪',refs}]});
  });
  try {
    const result=await reviewer.review('daily',{}, {'message-1':{role:'user'}});
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('longTerm[0].refs');
    expect(result.longTerm[0]).toMatchObject({title:'估值 仓位 跟踪',refs:['message-1']});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('persists individual service edits, pause and deletion across restarts',async()=>{
 const dir=temp();
 try{
  for(const initial of [true,false]){
   const app=createApp({config:config(dir),driver:new FakeDriver(),startSchedulers:false});
   try{
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const url='http://127.0.0.1:'+(app.server.address() as AddressInfo).port+'/api/settings/tasks';
    const list=async()=> (await fetch(url).then(r=>r.json())).filter((r:{kind:string})=>r.kind==='advisor-service');
    if(initial){
      app.store.settings.set('advisor.task.suggestions',{enabled:false,deleted:true,title:'旧名'});
      app.store.settings.set('advisor.task.estimates',{enabled:false,deleted:true});
      expect(await list()).toHaveLength(3);
      for(const id of ['estimates','suggestions']){
        const target=url+'/advisor-service/'+id;
        for(const method of ['PATCH','DELETE']){
          const r=await fetch(target,{method,headers:header,...(method==='PATCH'?{body:'{"title":"旧名","enabled":false}'}:{})});
          expect(r.status).toBe(403);
        }
        expect((await fetch(target+'/logs')).status).toBe(id==='estimates'?404:200);
      }
      for(const {id} of await list()){
       if(id==='suggestions')continue;
       const target=url+'/advisor-service/'+id;
       for(const patch of [{enabled:false},{title:'任务'+id,weekdaysOnly:true},{enabled:true}]){
         expect((await fetch(target,{method:'PATCH',headers:header,body:JSON.stringify(patch)})).status).toBe(200);
         expect((await list()).find((r:{id:string})=>r.id===id)).toMatchObject(patch);
       }
       expect((await fetch(target,{method:'DELETE',headers:header})).status).toBe(200);
      }
    }
    expect(await list()).toMatchObject([{id:'suggestions',enabled:true,title:'请示与建议'}]);
    const archive=await fetch(url+'/archive/ceo-daily/logs');
    expect(archive.headers.get('cache-control')).toContain('no-store');
    expect(await archive.json()).toEqual([]);
   }finally{await new Promise<void>(r=>app.server.close(()=>r()));await app.close();}
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it('binds weekly optimization to the installed instance and serves only its local guide',async()=>{
  const dir=temp();
  installWaveFund(dir,root);
  try{
    for(const first of [true,false]){
      const app=createApp({config:config(dir),startSchedulers:false});
      try{
        await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
        const base='http://127.0.0.1:'+(app.server.address() as AddressInfo).port+'/api/settings/';
        const list=async()=> (await fetch(base+'tasks').then(r=>r.json())).filter((t:{kind:string})=>t.kind==='fund-review');
        const display=async(body:object,id='wave_fund')=>fetch(base+'desk/fund-display?botId='+id,{method:'PUT',headers:header,body:JSON.stringify(body)});
        const edit={name:'新主升浪',introduction:'股'.repeat(100)};
        if(first){
          for(const patch of [{name:'短名'},{name:'股'.repeat(11)},{introduction:'股'.repeat(101)},{id:'new_fund'}])
            expect((await display({...edit,...patch})).status).toBe(400);
          expect((await display(edit,'advisor')).status).toBe(404);
          expect(await (await display(edit)).json()).toMatchObject({id:'wave_fund',name:edit.name,fundIntroduction:edit.introduction});
        }
        const managed=await (await fetch(base+'desk/bot-management',{headers:header})).json();
        expect(managed.bots[0]).toMatchObject({name:edit.name,intro:edit.introduction,id:'wave_fund'});
        expect(await (await fetch(base+'desk/bot-guide?botId=wave_fund',{headers:header})).json()).toMatchObject({introduction:edit.introduction});
        if(first){
          expect(await list()).toHaveLength(1);
          const [row]=await list();
          expect(row).toMatchObject({title:'每周策略复盘',enabled:true});
          const weekly=async()=>fetch(base+'desk/fund-bot-revisions?weekly=1&botId='+row.botId,{headers:header}).then(r=>r.json());
          expect(await weekly()).toMatchObject({instance:row.id,last:null,retrospective:null,independent:null,scheduled:null});
          const guide=join(dir,'bots',row.botId,'strategy','strategy.md');
          const before=readFileSync(guide,'utf8');
          const read=async()=> (await fetch(base+'desk/bot-guide?botId='+row.botId,{headers:header}).then(r=>r.json())).strategyGuide.markdown;
          expect(await read()).toBe(before);
          writeFileSync(guide,'## 本机独立说明');
          expect(await read()).toBe('## 本机独立说明');
          writeFileSync(guide,before);
          const url=base+'tasks/fund-review/'+row.id;
          for(const patch of [{enabled:false},{title:'周五复盘',weekday:5},{enabled:true}]){
            expect((await fetch(url,{method:'PATCH',headers:header,body:JSON.stringify(patch)})).status).toBe(200);
            expect((await list())[0]).toMatchObject(patch);
          }
          expect((await fetch(url,{method:'DELETE',headers:header})).status).toBe(200);
          expect(await weekly()).toMatchObject({enabled:false,settings:{deleted:true}});
        }
        expect(await list()).toHaveLength(0);
      }finally{await new Promise<void>(r=>app.server.close(()=>r()));await app.close();}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
