import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DEFAULT_REPO_ROOT as repo, dshSpawnSpec } from '../src/harness/dsh.js';
import { FakeDriver } from '../src/harness/fake.js';
import { strategyProcessKey, strategyCatalog, strategyPrompt, selectedStrategies } from '../src/strategies/skill-catalog.js';

const privateId = 'follow-private-funds';
const inflowId = 'follow-capital-inflows';

it('ships one local skill per published board and includes only selected evidence', () => {
  const skills = strategyCatalog(repo);
  const boards = JSON.parse(readFileSync(join(repo, 'config/ask-ai-prompts.json'), 'utf8'))['热门榜单'];
  expect(skills.map(s => [s.board, s.boardTitle])).toEqual(Object.entries(boards).map(([id, board]) => [id, (board as {名称:string}).名称]));
  const prompt = strategyPrompt(selectedStrategies(repo, [privateId, privateId]), {
    publishedAt:'2026-12-01', retained:['private'], boards:{private:{rows:[{name:'选中样本'}]}, out:{rows:[{name:'其他样本'}]}},
  });
  expect(prompt).toContain('跟随私募策略');
  expect(prompt).toContain('选中样本');
  expect(prompt).toContain('沿用上期');
  expect(prompt).not.toContain('其他样本');
  expect(() => selectedStrategies(repo, ['../other'])).toThrow();
});

it('carries exact selections through queued turns and delegation, and clears them on deselection', async () => {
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
  const sessions = vi.spyOn(driver, 'ensureSession');
  const app = createApp({config, driver, startSchedulers:false});
  try {
    await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    const send = (text: string, strategyIds: string[]) => fetch(url + '/api/bots/ceo/messages', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({text, strategyIds, deferIfBusy:true}),
    });
    const catalog = await (await fetch(url + '/api/strategy-skills')).json();
    expect(catalog).toHaveLength(8);
    expect(catalog[0]).not.toHaveProperty('body');
    expect((await send('非法选择', ['unknown'])).status).toBe(400);
    const ids = [privateId, inflowId];
    const first = await send('研究样本', ids);
    expect(first.status).toBe(202);
    const {taskId} = await first.json();
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    const child = await app.delegations.delegate({taskId,botId:'ceo',depth:0},
      {bot:'analyst',brief:'研究子样本',reportBack:false,waitSeconds:0});
    expect(child).toHaveProperty('id');
    await vi.waitFor(() => expect(prompts.some(p => p.bot === 'analyst' && p.text.includes('# 跟随私募策略') && p.text.includes('# 跟随大资金策略'))).toBe(true));
    const queued = await (await send('继续研究', [inflowId])).json();
    expect(queued.queued).toBe(true);
    expect(prompts[0]!.text).toContain('# 跟随私募策略');
    release();
    await vi.waitFor(() => expect(app.store.messages.get(queued.messageId)?.meta?.strategyIds).toEqual([inflowId]), {timeout:4000});
    await vi.waitFor(() => expect(prompts.filter(p => p.bot === 'ceo')).toHaveLength(2));
    expect(prompts.at(-1)!.text).not.toContain('# 跟随私募策略');
    expect(prompts.at(-1)!.text).toContain('# 跟随大资金策略');
    const ordinary = await send('继续', []);
    expect(ordinary.status).toBe(202);
    await vi.waitFor(() => expect(prompts.filter(p => p.bot === 'ceo')).toHaveLength(3), {timeout:4000});
    expect(prompts.at(-1)!.text).not.toContain('# 跟随大资金策略');
    expect(sessions.mock.calls.at(-1)?.[1].harnessSessionId).toBeNull();
    const bot = app.orchestrator.requireHired('analyst');
    dshSpawnSpec(bot, {dataDir, repoRoot:repo, dshHome:config.dshHome, modelOverlay:'', personaText:'研究员', strategyIds:ids});
    const scope = strategyProcessKey(bot.id, ids);
    const folder = join(dataDir, 'harness', 'strategy-scopes', 'bots', scope, 'skills');
    expect(readdirSync(folder).sort()).toEqual([...ids].sort());
    expect(readFileSync(join(dataDir, 'harness', 'dsh', scope + '.patch.yml'), 'utf8')).toContain(folder);
  } finally {
    release();
    await app.close();
    vi.unstubAllEnvs();
    rmSync(dir, {recursive:true, force:true});
  }
});
