import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DEFAULT_REPO_ROOT as repo } from '../src/harness/dsh.js';
import { FakeDriver } from '../src/harness/fake.js';
import { installWaveFund } from './fixtures/install-wave-fund.js';

it('ignores retired picker payloads in chat, queued turns and permits advisor consultation with the fund manager', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chives-strategies-'));
  const dataDir = join(dir, 'user-data');
  vi.stubEnv('CHIVES_FEATURE_DATA_URL', 'http://127.0.0.1:1/');
  const config = {...loadConfig({CHIVES_REPO_ROOT:repo, CHIVES_DATA_DIR:dataDir}), repoRoot:repo,
    botsDir:join(repo, 'bots'), dataDir, dshHome:join(dir, 'dsh'), port:0, harness:'fake' as const};
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const driver = new FakeDriver();
  const prompts: {bot:string; text:string}[] = [];
  driver.prompt = async (bot, _session, text, sink) => {
    prompts.push({bot:bot.id, text});
    if (prompts.length === 1) await gate;
    sink({type:'message',text:'样例'});
    return {stopReason:'end_turn'};
  };
  installWaveFund(dataDir,repo);
  const app = createApp({config, driver, startSchedulers:false});
  try {
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    const send = (text: string, strategyIds: string[]) => fetch(url + '/api/bots/advisor/messages', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({text, strategyIds, deferIfBusy:true}),
    });
    expect((await fetch(url + '/api/strategy-skills')).status).toBe(404);
    for (const id of ['advisor','wave_fund']) {
      const bot = app.registry.get(id)!;
      expect(bot.mcp).toContain('strategy');
      expect(bot.strategies,id).toEqual(['wave_fund']);
      expect(bot.strategy_alerts).toBe(false);
    }
    expect(app.registry.get('wave_fund')?.mcp).toEqual(expect.arrayContaining(['strategy','cn_market']));
    const ids = ['retired-selection'];
    const first = await send('研究样本', ids);
    expect(first.status).toBe(202);
    const {taskId} = await first.json();
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    const child = await app.delegations.delegate({taskId,botId:'advisor',depth:0},
      {bot:'wave_fund',brief:'研究子样本',reportBack:false,waitSeconds:0});
    expect(child).toHaveProperty('id');
    await vi.waitFor(()=>expect(prompts.some(p => p.bot === 'wave_fund')).toBe(true));
    const managerPrompt=prompts.find(p=>p.bot==='wave_fund')!.text;
    expect(managerPrompt).toContain('独立经营模拟账户。');
    expect(managerPrompt).toContain('本机模拟账本');
    const queued = await (await send('继续研究', ids)).json();
    expect(queued.queued).toBe(true);
    release();
    await vi.waitFor(() => expect(prompts.filter(p => p.bot === 'advisor')).toHaveLength(2), {timeout:4000});
    expect(app.store.messages.get(queued.messageId)?.meta ?? {}).not.toHaveProperty('strategyIds');
    for (const item of prompts) expect(item.text).not.toContain('retired-selection');
    expect(app.store.tasks.get(taskId)?.contextMeta ?? {}).not.toHaveProperty('strategyIds');
    await vi.waitFor(()=>expect(app.store.tasks.findRunning('wave_fund')).toBeUndefined());
    const before=prompts.filter(p=>p.bot==='wave_fund').length;
    const blocked=await app.orchestrator.submitMessage('wave_fund','请把模拟盘里的宁德时代卖掉');
    await vi.waitFor(()=>expect(app.store.tasks.get(blocked.taskId)?.status).toBe('done'));
    expect(app.store.messages.listByTask(blocked.taskId).findLast(m=>m.role==='bot')?.content)
      .toContain('模拟交易由主升浪策略引擎独立执行');
    expect(prompts.filter(p=>p.bot==='wave_fund')).toHaveLength(before);

  } finally {
    release();
    await app.close();
    vi.unstubAllEnvs();
    rmSync(dir, {recursive:true, force:true});
  }
});
