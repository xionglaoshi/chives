import {legacyServiceRegistry} from './support.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DEFAULT_REPO_ROOT as repo } from '../src/harness/dsh.js';
import { botWorkspace } from '../src/deliverables/files.js';
import { FakeDriver } from '../src/harness/fake.js';

it('forwards the selected historical turn verbatim and executes a queued review as the recipient', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chives-forward-'));
  const dataDir = join(dir, 'user-data');
  const config = {...loadConfig({CHIVES_DATA_DIR:dataDir}), dataDir, repoRoot:repo, botsDir:join(repo,'apps/server/test/fixtures/bots'),
    dshHome:join(dir, 'dsh'), port:0, harness:'fake' as const};
  const driver = new FakeDriver();
  const seen: {bot:string; prompt:string}[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  driver.prompt = async (bot, _session, prompt, sink) => {
    seen.push({bot:bot.id, prompt});
    if (seen.length === 1) await gate;
    sink({type:'message',text:'岗位评议完成'});
    return {stopReason:'end_turn'};
  };
  const app = createApp({config,registry:legacyServiceRegistry(), driver, startSchedulers:false});
  try {
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    const send = (bot:string, body:object) => fetch(url + '/api/bots/' + bot + '/messages', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body),
    });
    const createdAt = '2026-12-03T05:42:00.000Z';
    const task = app.store.tasks.create({botId:'ceo',startedAt:createdAt});
    const append = (id:string, role:'user'|'bot', content:string) => app.store.messages.append({
      id, taskId:task.id, botId:'ceo', role, kind:'text', content, createdAt,
    });
    append('previous','user','此前约定的比较基准');
    append('q1','user','早先问题 {{目标岗位}}');
    const original = '**观点原文**\n\n第二段 {{原问题}}';
    append('r1','bot',original);
    append('q2','user','稍后的无关问题');
    expect((await send('ceo',{forwardReplyId:'r1'})).status).toBe(400);
    expect((await send('cro',{forwardReplyId:'q1'})).status).toBe(404);
    expect((await send('cro',{text:'已有任务'})).status).toBe(202);
    await vi.waitFor(() => expect(seen.length).toBe(1));
    const response = await send('cro',{forwardReplyId:'r1',deferIfBusy:true});
    expect(response.status).toBe(202);
    const result = await response.json();
    expect(result.queued).toBe(true);
    release();
    await vi.waitFor(() => expect(seen.length).toBe(2), {timeout:5000});
    const saved = app.store.messages.get(result.messageId)!;
    expect(saved.botId).toBe('cro');
    expect(saved.content).toContain('总经理在2026-12-03 13:42（北京时间）');
    expect(saved.content).toContain('风控总监');
    expect(saved.content).toContain('早先问题 {{目标岗位}}');
    expect(saved.content).not.toContain('稍后的无关问题');
    expect(saved.content.endsWith(original)).toBe(true);
    const attachment = (saved.meta?.attachments as {path:string}[])[0]!;
    expect(saved.content).toContain(attachment.path);
    const context = readFileSync(join(botWorkspace(dataDir,'cro'),attachment.path),'utf8');
    expect(context).toContain('此前约定的比较基准');
    expect(context).toContain(original);
    expect(context).not.toContain('稍后的无关问题');
    expect(seen[1]!.bot).toBe('cro');
    expect(seen[1]!.prompt).toContain(saved.content);
  } finally {
    release();
    await app.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
