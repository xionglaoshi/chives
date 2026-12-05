import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { FakeDriver } from '../src/harness/fake.js';
import { buildDshPatch } from '../src/harness/dsh.js';
import type {TemporaryPromptOptions} from '../src/harness/types.js';
import { meetingPolicyPath } from '../src/meetings/policy.js';

it('loads the shipped rules in an actual meeting request and excludes them from ordinary CEO chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chives-meeting-scope-'));
  const config = {...loadConfig({CHIVES_DATA_DIR:dir}), dshHome:join(dir,'dsh'), port:0, harness:'fake' as const};
  const source = readFileSync(join(config.repoRoot,meetingPolicyPath),'utf8').trim();
  const privateTurns:string[] = [], meetingTurns:string[] = [];
  const scopes:TemporaryPromptOptions[]=[];
  const driver = Object.assign(new FakeDriver(),{
    async temporaryPrompt(_bot:unknown, text:string, opts:TemporaryPromptOptions) {
      scopes.push(opts);
      meetingTurns.push(text);
      return text.includes('[会议阶段 plan]') ? '{"topic":"测试","question":"回顾","assignments":[]}' : '没有先前的发言。';
    },
  });
  driver.prompt = async (_bot,_session,text,sink) => {
    privateTurns.push(text);sink({type:'message',text:'收到'});return {stopReason:'end_turn'};
  };
  vi.stubEnv('CHIVES_FEATURE_DATA_URL','http://127.0.0.1:1/');
  const app = createApp({config,driver,startSchedulers:false});
  try {
    await new Promise<void>(r=>app.server.listen(0,'127.0.0.1',r));
    const base='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
    const post=(route:string,body:object)=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json','x-chives-meeting':'1'},body:JSON.stringify(body)});
    vi.spyOn(app.memory,'renderInjection').mockReturnValue('其他会话的哨兵内容不许出现在散会记录');
    const {meeting}=await (await post('/api/meetings',{})).json();
    expect((await post('/api/meetings/'+meeting.id+'/question',{key:'recap',text:'请回顾本次会议。'})).ok).toBe(true);
    const turns=2*app.registry.residents().length; // plan, each specialist and receipt, summary
    await vi.waitFor(()=>expect(meetingTurns.length).toBe(turns));
    expect((await post('/api/meetings/'+meeting.id+'/close',{})).ok).toBe(true);
    await vi.waitFor(()=>expect(meetingTurns.length).toBe(turns+1));
    expect(meetingTurns.at(-1)).toContain(meeting.id);
    expect(meetingTurns.at(-1)).toContain('请回顾本次会议。');
    expect(scopes.at(-1)?.meetingRecordOnly).toBe(true);
    expect(scopes.some(o=>o.meetingResearch)).toBe(true);
    scopes.forEach((o,i)=>{if(!o.meetingResearch){expect(o.meetingRecordOnly).toBe(true);expect(meetingTurns[i]).not.toContain('其他会话的哨兵内容')}});
    const patch=buildDshPatch(app.registry.get('ceo')!,{dataDir:dir,personaText:'仅本场材料',meetingRecordOnly:true,workspaceWrite:false,attachmentsRead:false});
    expect(patch).toContain('customSkillDirs: []');expect(patch).not.toContain('chives-staff-boundary');
    expect((await post('/api/bots/ceo/messages',{text:'普通私聊测试'})).status).toBe(202);
    await vi.waitFor(()=>expect(privateTurns.length).toBe(1));
    expect(meetingTurns.every(t=>t.includes(source))).toBe(true);
    expect(privateTurns[0]).not.toContain('# Chives 会议模式管理规范');
    expect(privateTurns[0]).toContain('普通私聊测试');
  } finally {
    app.sse.closeAll();await new Promise<void>(r=>app.server.close(()=>r()));
    await app.close();vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true});
  }
});
