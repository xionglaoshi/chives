import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DEFAULT_REPO_ROOT as repo } from '../src/harness/dsh.js';
import { FakeDriver } from '../src/harness/fake.js';

it('ignores retired picker payloads in chat, queued turns and delegations', async () => {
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
  const app = createApp({config, driver, startSchedulers:false});
  try {
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    const send = (text: string, strategyIds: string[]) => fetch(url + '/api/bots/ceo/messages', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({text, strategyIds, deferIfBusy:true}),
    });
    expect((await fetch(url + '/api/strategy-skills')).status).toBe(404);
    for (const id of ['ceo','analyst','cio','cro','hqr']) {
      const bot = app.registry.get(id)!;
      expect(bot.mcp).toContain('strategy');
      expect(bot.strategies).toEqual(['zhushenglang']);
      expect(bot.strategy_alerts !== false).toBe(id === 'cio');
    }
    expect(app.registry.get('mmo')?.mcp).not.toContain('strategy');
    const ids = ['retired-selection'];
    const first = await send('研究样本', ids);
    expect(first.status).toBe(202);
    const {taskId} = await first.json();
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    const child = await app.delegations.delegate({taskId,botId:'ceo',depth:0},
      {bot:'analyst',brief:'研究子样本',reportBack:false,waitSeconds:0});
    expect(child).toHaveProperty('id');
    await vi.waitFor(() => expect(prompts.some(p => p.bot === 'analyst')).toBe(true));
    const queued = await (await send('继续研究', ids)).json();
    expect(queued.queued).toBe(true);
    release();
    await vi.waitFor(() => expect(prompts.filter(p => p.bot === 'ceo')).toHaveLength(2), {timeout:4000});
    expect(app.store.messages.get(queued.messageId)?.meta ?? {}).not.toHaveProperty('strategyIds');
    for (const item of prompts) expect(item.text).not.toContain('retired-selection');
    expect(app.store.tasks.get(taskId)?.contextMeta ?? {}).not.toHaveProperty('strategyIds');
    expect(app.store.tasks.get(child.id)?.contextMeta ?? {}).not.toHaveProperty('strategyIds');
  } finally {
    release();
    await app.close();
    vi.unstubAllEnvs();
    rmSync(dir, {recursive:true, force:true});
  }
});
