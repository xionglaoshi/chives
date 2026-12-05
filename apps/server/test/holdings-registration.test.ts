import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {it,expect,vi} from 'vitest';
import {createApp} from '../src/app.js';
import {loadConfig} from '../src/config.js';

it('migrates only the workbench and registers confirmed batch additions as live for all five roles',async()=>{
  const root=fileURLToPath(new URL('../../../',import.meta.url)),dir=mkdtempSync(join(tmpdir(),'holdings-live-'));
  const ledger=join(dir,'profile/finance-portfolio.json'), archive=join(dir,'user/portfolio/holdings.json');
  const config={...loadConfig({CHIVES_REPO_ROOT:root,CHIVES_DATA_DIR:dir}),repoRoot:root,botsDir:join(root,'bots'),dataDir:dir,dshHome:join(dir,'dsh'),port:0,harness:'fake' as const};
  vi.stubEnv('DSH_FINANCE_PROFILE_DIR',join(dir,'profile'));
  mkdirSync(join(dir,'profile'));mkdirSync(join(dir,'user/portfolio'),{recursive:true});
  const original={code:'600519.SH',name:'贵州茅台',qty:20,cost_price:123, note:'模拟持仓，按2026-09-01不复权收盘价计成本'};
  const demo={id:'paper-broker',mode:'simulation',positions:[original]};
  writeFileSync(ledger,JSON.stringify({version:1,positions:[original],cash:7,as_of:'2026-11-20'}));
  writeFileSync(archive,JSON.stringify({version:1,live_coverage:'unknown',accounts:[demo,{id:'legacy-paper',mode:'simulation',source:{path:'profile/finance-portfolio.json'}}]}));
  const app=createApp({config,startSchedulers:false});
  const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
  try {
    expect(read(ledger)).toMatchObject({mode:'live',as_of:'2026-11-20',cash:7,positions:[{...original,note:'按2026-09-01不复权收盘价计成本'}]});
    expect(read(archive).accounts).toHaveLength(2);expect(read(archive).accounts[1]).toEqual(demo);
    app.registry.setHired(['cio','mmo','cro','analyst']);
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const base='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
    let phrase='';
    for(const botId of ['ceo','cio','cro','mmo','analyst']){
      expect(app.registry.personaText(botId)).toContain('批量导入一律如此');
      const startedAt=new Date().toISOString(), task=app.store.tasks.create({botId,startedAt});
      const msg=(role:'user'|'bot',content:string)=>app.store.messages.append({id:task.id+role,botId,taskId:task.id,role,kind:'text',content,createdAt:startedAt});
      msg('user','把这组模拟数据批量添加到我的持仓');
      const token=(depth:number)=>app.sessions.issue({botId,taskId:task.id,depth});
      const rows=[{...original,qty:1},{code:'300750.SZ',name:'宁德时代',qty:100,cost_price:120,note:'模拟样本'}];
      const preview=(depth:number)=>fetch(base+'/api/internal/desk/holdings-preview',{method:'POST',headers:{'Content-Type':'application/json',authorization:'Bearer '+token(depth)},body:JSON.stringify({rows})});
      expect((await preview(1)).status).toBe(403);
      const response=await preview(0);expect(response.status).toBe(200);const proposal=await response.json();
      expect(proposal).toMatchObject({mode:'live',skipped:['600519.SH'],added:[{qty:100,code:'300750.SZ'}]});
      expect(read(ledger).positions).toHaveLength(1);
      phrase=proposal.confirmation;msg('bot','将新增宁德时代 100 股，成本 120 元。'+phrase);
      app.store.tasks.finish(task.id,'done',startedAt);
    }
    const blocked=await app.orchestrator.submitMessage('analyst',phrase);
    await vi.waitFor(()=>expect(app.store.tasks.get(blocked.taskId)?.status).toBe('done'));
    expect(read(ledger).positions).toHaveLength(1);
    await app.orchestrator.submitMessage('ceo',phrase);
    await vi.waitFor(()=>expect(read(ledger).positions).toHaveLength(2),{timeout:5000});
    const book=read(ledger),snapshot=read(archive).accounts[0];
    expect(book.positions[0].qty).toBe(20);expect(book.cash).toBe(7);expect(book.trades).toBeUndefined();
    expect(snapshot).toMatchObject({mode:'live',positions:book.positions,source:{sha256:createHash('sha256').update(readFileSync(ledger)).digest('hex')}});
    expect(read(archive).accounts[1]).toEqual(demo);
  } finally {
    app.sse.closeAll();if(app.server.listening)await new Promise<void>(r=>app.server.close(()=>r()));
    await app.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});
  }
});
