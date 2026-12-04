import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp, type ChivesApp } from '../src/app.js';
import type {
  BotProfile,
  WorkspaceFileList,
} from '../src/api/protocol.js';
import {
  closeServer,
  listen,
  testConfig,
} from './support.js';

const directories: string[] = [];
const apps: Array<{ app: ChivesApp; baseUrl: string }> = [];

afterEach(async () => {
  for (const entry of apps.splice(0)) {
    entry.app.sse.closeAll();
    await closeServer(entry.app.server);
    await entry.app.close();
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function workspaceOf(dataDir: string, botId: string): string {
  return join(dataDir, 'bots', botId, 'workspace');
}

interface StartOptions {
  revealExec?: (
    file: string,
    args: readonly string[],
    callback: (error: Error | null) => void,
  ) => void;
  platform?: NodeJS.Platform;
}

async function startApp(
  dataDir: string,
  options: StartOptions = {},
): Promise<{ app: ChivesApp; baseUrl: string }> {
  const config = testConfig(dataDir);
  config.defaultRoute = { provider: 'deepseek', model: 'deepseek-v4.1-flash' };
  const app = createApp({
    config,
    ...(options.revealExec === undefined ? {} : { revealExec: options.revealExec }),
    ...(options.platform === undefined ? {} : { platform: options.platform }),
  });
  const baseUrl = await listen(app.server);
  const entry = { app, baseUrl };
  apps.push(entry);
  return entry;
}

async function stop(entry: { app: ChivesApp; baseUrl: string }): Promise<void> {
  const index = apps.indexOf(entry);
  if (index >= 0) apps.splice(index, 1);
  entry.app.sse.closeAll();
  await closeServer(entry.app.server);
  await entry.app.close();
}

function seedDeliverable(app: ChivesApp, botId: string, path: string): void {
  const task = app.store.tasks.create({
    botId,
    title: 'profile fixture',
    startedAt: new Date().toISOString(),
  });
  app.store.deliverables.add({
    id: `d-${botId}-${path.replaceAll('/', '-')}`,
    taskId: task.id,
    botId,
    path,
    kind: 'markdown',
    size: 4,
    createdAt: new Date().toISOString(),
  });
}

describe('bot profile API', () => {
  it('shows the installed asset catalog and rejects changes to a Bot definition', async () => {
    const { baseUrl } = await startApp(await tempDir('chives-skill-mode-'));
    const url = baseUrl + '/api/bots/expert/assets';
    const { options, profile } = await (await fetch(url)).json();
    expect(options.skills).toEqual(expect.arrayContaining(['dcf-model','daily-review','investor-lenses']));
    const response=await fetch(url,{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...profile,skillMode:'all',skills:['dcf-model']})});
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error:{code:'bot_definition_read_only'}});
    expect((await (await fetch(url)).json()).profile).toEqual(profile);
  });

  it('returns manifest data, skill descriptions, workspace stats, and placeholders', async () => {
    const dataDir = await tempDir('chives-profile-');
    const workspace = workspaceOf(dataDir, 'expert');
    mkdirSync(join(workspace, 'notes'), { recursive: true });
    writeFileSync(join(workspace, 'a.md'), 'abcd');
    writeFileSync(join(workspace, 'notes', 'b.md'), '123456');
    const { app, baseUrl } = await startApp(dataDir);
    seedDeliverable(app, 'expert', 'a.md');

    const response = await fetch(`${baseUrl}/api/bots/expert/profile`);
    expect(response.status).toBe(200);
    const profile = (await response.json()) as BotProfile;

    expect(profile.bot).toMatchObject({
      id: 'expert',
      name: '投资专家',
      modelDisplayName: 'deepseek-v4.1-flash',
      workspacePath: workspace,
    });
    expect(profile.role).toContain('默认入口');
    expect(profile.personaSummary.startsWith('你的名字是「投资专家」')).toBe(true);
    expect(profile.personaSummary).not.toContain('# 投资专家');

    const idea = profile.skills.find((skill) => skill.name === 'idea-generation');
    expect(idea?.description.startsWith('A 股选股漏斗')).toBe(true);
    expect(profile.mcp).toContain('paper_broker');
    expect(profile.tools).toEqual({ code: 'sandboxed', write: 'workspace-only' });
    expect(profile.canDelegateTo).toEqual(
      expect.arrayContaining([{ id: 'equity-analyst', name: '个股分析师' }]),
    );
    expect(profile.canDelegateTo.find((entry) => entry.id === 'research')?.name).toBe('研究员');
    expect(profile.memoryPolicy).toEqual({ user: 'read', bot: 'read-write' });
    expect(profile.tradingGuard).toBe(true);
    expect(profile.model).toBe('deepseek-v4.1-flash');
    expect(profile.workspace).toEqual({ path: workspace, fileCount: 2, totalBytes: 10 });
    expect(profile.recentDeliverables.map((entry) => entry.path)).toEqual(['a.md']);
    expect(profile.memory).toEqual({
      count: 0,
      limit: 200,
      items: [],
      available: true,
      updatedAt: null,
    });
    expect(profile.defaults).toEqual({
      name: '投资专家',
      avatar: { emblem: 'crown', tone: 'gold' },
    });
  });


  it('lists one workspace directory level newest first and guards traversal', async () => {
    const dataDir = await tempDir('chives-profile-files-');
    const workspace = workspaceOf(dataDir, 'expert');
    mkdirSync(join(workspace, 'notes'), { recursive: true });
    writeFileSync(join(workspace, 'old.md'), 'old');
    writeFileSync(join(workspace, 'new.md'), 'new');
    writeFileSync(join(workspace, 'notes', 'nested.md'), 'nested');
    utimesSync(join(workspace, 'old.md'), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    utimesSync(join(workspace, 'new.md'), new Date('2026-02-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z'));
    const { app, baseUrl } = await startApp(dataDir);
    seedDeliverable(app, 'expert', 'new.md');

    const root = (await (await fetch(`${baseUrl}/api/bots/expert/files`)).json()) as WorkspaceFileList;
    expect(root.dir).toBe('');
    expect(root.files.map((file) => file.name)).toEqual(['new.md', 'old.md']);
    expect(root.files[0]).toMatchObject({ path: 'new.md', kind: 'markdown', size: 3 });
    expect(root.files[0]?.deliverableId).not.toBeNull();

    const nested = (await (
      await fetch(`${baseUrl}/api/bots/expert/files?dir=notes`)
    ).json()) as WorkspaceFileList;
    expect(nested.dir).toBe('notes');
    expect(nested.files.map((file) => file.path)).toEqual(['notes/nested.md']);

    expect((await fetch(`${baseUrl}/api/bots/expert/files?dir=..`)).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/bots/expert/files?dir=missing`)).status).toBe(404);
  });

  it('skips files whose symlink resolves outside the workspace', async () => {
    const dataDir = await tempDir('chives-profile-symlink-');
    const workspace = workspaceOf(dataDir, 'expert');
    mkdirSync(workspace, { recursive: true });
    const outside = join(dataDir, 'outside.txt');
    writeFileSync(outside, 'secret');
    symlinkSync(outside, join(workspace, 'leak.txt'));
    const { baseUrl } = await startApp(dataDir);
    const root = (await (await fetch(`${baseUrl}/api/bots/expert/files`)).json()) as WorkspaceFileList;
    expect(root.files).toEqual([]);
  });

  it('opens the workspace in Finder through the injected exec', async () => {
    const dataDir = await tempDir('chives-profile-reveal-');
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const revealExec = (
      file: string,
      args: readonly string[],
      callback: (error: Error | null) => void,
    ): void => {
      calls.push({ file, args });
      callback(null);
    };
    const { baseUrl } = await startApp(dataDir, { revealExec, platform: 'darwin' });
    const response = await fetch(`${baseUrl}/api/bots/expert/reveal`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(calls).toEqual([{ file: 'open', args: [workspaceOf(dataDir, 'expert')] }]);
  });
});

describe('PATCH /api/bots/:id', () => {
  it('rejects name and avatar mutations and retains manifest defaults across restart', async () => {
    const dataDir=await tempDir('chives-patch-readonly-');
    const first=await startApp(dataDir);
    for(const body of [{displayName:'阿金',avatar:{emblem:'shield',tone:'ink'}},{displayName:null,avatar:null}]){
      const response=await fetch(first.baseUrl+'/api/bots/expert',{method:'PATCH',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({error:{code:'bot_definition_read_only'}});
    }
    await stop(first);
    const second=await startApp(dataDir);
    const profile:BotProfile=await (await fetch(second.baseUrl+'/api/bots/expert/profile')).json();
    expect(profile.bot).toMatchObject({name:profile.defaults.name,avatar:profile.defaults.avatar});
  });
});
