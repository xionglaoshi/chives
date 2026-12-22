import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync,symlinkSync,appendFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AddressInfo} from 'node:net';
import {DatabaseSync} from 'node:sqlite';
import {it,expect,vi} from 'vitest';
import {createApp} from '../src/app.js';
import {loadConfig} from '../src/config.js';
import {FakeDriver} from '../src/harness/fake.js';
import {DEFAULT_REPO_ROOT as repo} from '../src/harness/dsh.js';

it('browses real files, filters/paginates SQLite, exports a WAL snapshot, and rebuilds only the index', async()=>{
  const dir=mkdtempSync(join(tmpdir(),'library-files-'));
  const data=join(dir,'user-data'),user=join(data,'user');
  const python=process.env.CALENDAR_PYTHON??(process.platform==='win32'?'python':'python3');
  const run=(action:string,body:unknown={},out?:string)=>JSON.parse(execFileSync(python,[join(repo,'scripts/user_data_desk.py'),data,action,...(out?[out]:[])],{input:JSON.stringify(body),encoding:'utf8',stdio:['pipe','pipe','pipe']}));
  let db:DatabaseSync|undefined;
  try{
    execFileSync(python,[join(repo,'scripts/user_archive.py'),'--data',data,'init']);
    const name='wiki/研究委托/提问.md';
    writeFileSync(join(user,name),'# 文章\n\n按正文命中测试');
    mkdirSync(join(user,'新目录'));
    writeFileSync(join(user,'新目录/附件.bin'),Buffer.from([0,13,255]));
    symlinkSync(join(dir,'outside'),join(user,'新目录/库外'));
    writeFileSync(join(dir,'outside'),'outside');
    db=new DatabaseSync(join(user,'portfolio/trades.sqlite'));
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    const insert=db.prepare('INSERT INTO trades(id,account,mode,market,symbol,executed_at,side,quantity,price,currency,source,source_trade_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
    for(let i=0;i<35;i++)insert.run(String(i),i<33?'A':'B','simulation','SH','600000','2026-12-01','buy','1','5','CNY','fixture',String(i));
    const catalog=run('summary');
    expect(catalog.files.map((f:{path:string})=>f.path)).toContain('新目录/附件.bin');
    expect(catalog.files.map((f:{path:string})=>f.path)).not.toContain('新目录/库外');
    expect(run('search',{query:'正文命中'})).toEqual([name]);
    expect(()=>run('preview',{path:'../outside'})).toThrow();
    expect(()=>run('preview',{path:'新目录/库外'})).toThrow();
    const trades={path:'portfolio/trades.sqlite',table:'trades',account:'A',page:2};
    expect(run('preview',trades)).toMatchObject({total:33,page:2,rows:expect.any(Array)});
    expect(run('preview',trades).rows).toHaveLength(3);
    const zip=join(dir,'export.zip'), csv=join(dir,'filtered.csv');
    run('export',{groups:['wiki','portfolio']},zip);
    const list=execFileSync(python,['-c',`import sqlite3,zipfile,sys
from pathlib import Path
with zipfile.ZipFile(sys.argv[1]) as z:
 print(z.namelist())
 p=Path(sys.argv[2])/"check.sqlite"
 p.write_bytes(z.read("user/portfolio/trades.sqlite"))
 print(sqlite3.connect(p).execute("select count(*) from trades").fetchone()[0])`,zip,dir],{encoding:'utf8'});
    expect(list).toContain(name);
    expect(list).toContain('导出清单.md');
    expect(list.trim().endsWith('35')).toBe(true);
    expect(list).not.toContain('新目录/');
    run('download',{...trades,csv:true},csv);
    expect(readFileSync(csv,'utf8').trimEnd().split('\n')).toHaveLength(34);
    const legacy=new DatabaseSync(join(user,'新目录/legacy.sqlite'));
    legacy.exec("CREATE TABLE trades(id TEXT); INSERT INTO trades VALUES ('private')");
    legacy.close();
    const incomplete={...trades,path:'新目录/legacy.sqlite'};
    expect(()=>run('preview',incomplete)).toThrow();
    expect(()=>run('download',{...incomplete,csv:true},join(dir,'unsafe.csv'))).toThrow();
    const idx=join(user,'user-index.md'),attributes=readFileSync(join(user,'attributes/values.json'));
    appendFileSync(idx,'\n## 私人补记\n自己写的内容原样保留。\n');
    run('reindex');
    const first=readFileSync(idx,'utf8');
    expect(first).toContain('## 私人补记\n自己写的内容原样保留。');
    expect(run('reindex').changed).toEqual([]);
    expect(readFileSync(idx,'utf8')).toBe(first);
    expect(readFileSync(join(user,'attributes/values.json'))).toEqual(attributes);
  }finally{db?.close();rmSync(dir,{recursive:true,force:true});}
});

it('organizes today’s new evidence in a visible advisor task, reads a real receipt, and leaves the daily cursor intact',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'library-memory-')),dataDir=join(dir,'user-data');
  const config={...loadConfig({CHIVES_REPO_ROOT:repo,CHIVES_DATA_DIR:dataDir}),repoRoot:repo,botsDir:join(repo,'bots'),dataDir,dshHome:join(dataDir,'dsh'),port:0,harness:'fake' as const};
  const driver=new FakeDriver();
  let prompts=0;
  driver.prompt=async(bot,_session,prompt,sink)=>{
    if(prompt.startsWith('[Chives 任务小结]')){
      sink({type:'message',text:JSON.stringify({title:'整理短期记忆',conclusion:'已整理',key_numbers:[],deliverables:[],open_questions:[],symbols:[],memories:[]})});
      return {stopReason:'end_turn'};
    }
    prompts++;expect(bot.id).toBe('advisor');
    if(prompts===2){
      expect(prompt).toContain('周五交付已办结');
      const groups=JSON.parse(readFileSync(join(dataDir,'user-archive-state/ceo-recent.json'),'utf8'));
      const original=Object.keys(groups).find(k=>k.startsWith('manual-'));
      sink({type:'message',text:JSON.stringify({added:[],closed:[{id:original+':0',reason:'用户已确认交付',refs:['sources/owner-correction.json']}]})});
      return {stopReason:'end_turn'};
    }
    expect(prompt).toContain('请关注周五的交付');
    sink({type:'message',text:JSON.stringify({added:[{text:'周五跟进交付。',refs:['sample-note']}],closed:[]})});
    return {stopReason:'end_turn'};
  };
  const app=createApp({config,driver,startSchedulers:false});
  try{
    execFileSync(process.env.CALENDAR_PYTHON??(process.platform==='win32'?'python':'python3'),[join(repo,'scripts/user_archive.py'),'--data',dataDir,'init']);
    await new Promise<void>(ok=>app.server.listen(0,'127.0.0.1',ok));
    const url='http://127.0.0.1:'+(app.server.address() as AddressInfo).port+'/api/settings/desk/user-library';
    const headers={'content-type':'application/json','X-Chives-Kernel-Manager':'local'};
    const launch=async()=>{const r=await fetch(url+'/memory',{method:'POST',headers,body:'{}'});expect(r.status).toBe(200);return r.json();};
    const empty=await launch();expect(empty.status).toBe('unchanged');expect(prompts).toBe(0);
    expect((await fetch(url)).status).toBe(403);
    const at=new Date().toISOString();
    const task=app.store.tasks.create({botId:'advisor',startedAt:at});
    app.store.messages.append({id:'sample-note',botId:'advisor',taskId:task.id,role:'user',kind:'text',content:'请关注周五的交付',createdAt:at});
    app.store.tasks.finish(task.id,'done',at);
    const manual=await launch();expect(manual.status).toBe('running');
    await vi.waitFor(()=>expect(app.store.tasks.get(manual.id)?.status).toBe('done'),{timeout:5000});
    const dashboard=await (await fetch(url,{headers})).json();
    expect(dashboard.memoryReceipt.added[0].refs).toEqual(['sample-note']);
    expect(dashboard.memoryReceipt.diff).toContain('周五跟进交付');
    expect(readFileSync(join(dataDir,'user',dashboard.memoryReceipt.source),'utf8')).toContain('sample-note');
    expect(app.store.messages.listByTask(manual.id).some(m=>m.role==='bot'&&m.content.includes('新增 1 项'))).toBe(true);
    expect((await launch()).status).toBe('unchanged');
    expect(prompts).toBe(1);
    let latest=await (await fetch(url,{headers})).json();
    expect(latest.memoryReceipt.retained[0].text).toBe('周五跟进交付。');
    writeFileSync(join(dataDir,'user/sources/owner-correction.json'),JSON.stringify({origin:'owner',effective_at:at,decisions:{delivery:'周五交付已办结'}}));
    const [again,concurrent]=await Promise.all([launch(),launch()]);
    expect(again.id).toBe(concurrent.id);
    await vi.waitFor(()=>expect(app.store.tasks.get(again.id)?.status).not.toBe('running'),{timeout:5000});
    expect(app.store.tasks.get(again.id)?.status,JSON.stringify(app.store.messages.listByTask(again.id))).toBe('done');
    latest=await (await fetch(url,{headers})).json();
    expect(latest.memoryReceipt.closed[0]).toMatchObject({text:'周五跟进交付。',refs:['sources/owner-correction.json']});
    expect(latest.memoryReceipt.retained).toHaveLength(0);
    expect((await launch()).status).toBe('unchanged');
    expect(prompts).toBe(2);
    expect(app.store.settings.get('ceo.archive.daily.cursor')).toBeUndefined();
  }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
},15000);
