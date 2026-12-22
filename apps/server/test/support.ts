import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fundCatalog} from '../src/strategies/catalog.js';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BotRegistry as Registry } from '../src/bots/registry.js';
import { fileURLToPath } from 'node:url';

import { buildCatalog, loadBots, type BotManifest, type BotRegistry } from '../src/bots/index.js';
import type { ChivesConfig } from '../src/config.js';

export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

let officialFixture:string|undefined;
export function officialFixtureBots() {
  if(officialFixture)return officialFixture;
  const root=mkdtempSync(join(tmpdir(),'chives-public-test-bots-'));
  process.once('exit',()=>rmSync(root,{recursive:true,force:true}));
  const directory=join(root,'bots');
  const source=join(repoRoot,'bots');
  mkdirSync(directory,{recursive:true});
  for(const id of ['advisor','_shared'])cpSync(join(source,id),join(directory,id),{recursive:true});
  mkdirSync(join(root,'config'));
  cpSync(join(repoRoot,'config','fund-strategies.json'),join(root,'config','fund-strategies.json'));
  const portraits=JSON.parse(readFileSync(join(repoRoot,'apps/web/public/bot-portraits/catalog.json'),'utf8')) as
    {id:string;group:string}[];
  const reserved=readFileSync(join(source,'advisor','bot.yaml'),'utf8').match(/^portrait_id: (.+)$/m)?.[1];
  const images=['man','woman'].flatMap(group=>portraits.filter(row=>row.group===group&&row.id!==reserved)
    .slice(0,10).map(row=>row.id));
  for(const [i,spec] of fundCatalog(repoRoot).entries()){
    const dir=join(directory,spec.botId);
    mkdirSync(dir);
    writeFileSync(join(dir,'bot.yaml'),[
      'id: '+spec.botId,'name: '+spec.name,'permanent: false','meeting_order: 20',
      'role: '+JSON.stringify(spec.summary),'persona: persona.md','portrait_id: '+images[i],
      'avatar: {emblem: peak, tone: gold}','model: default',
      'skills: [technical-signals, research-conventions, stock-analysis, company-profile, financial-statement, daily-review, portfolio-risk-review, risk-boundary, quant-backtest-review, premarket-check, trade-pitch]',
      spec.id==='zhushenglang'?'mcp: [strategy, cn_market]':'mcp: [cn_market]',
      'strategies: ['+spec.id+']','strategy_alerts: false','tools: {code: sandboxed, write: workspace-only}',
      'can_delegate_to: []','routines: []','memory: {user: read, bot: read-write}','background: false',
      'trading_guard: false','panels: [strategy:'+spec.id+']','',
    ].join('\n'));
    writeFileSync(join(dir,'persona.md'),'用于测试策略权限、账本和工作台。'+spec.summary+'\n');
  }
  officialFixture=directory;
  return directory;
}

export function testConfig(dataDir: string): ChivesConfig {
  return {
    repoRoot,
    legacyFundTemplates:true,
    botsDir: `${repoRoot}/apps/server/test/fixtures/bots`,
    dataDir,
    port: 0,
    harness: 'fake',
    dshHome: '',
    dshOverlay: '',
    gatewayUrl: 'http://127.0.0.1:1',
    maxProcesses: 3,
    idleMs: 60_000,
    delegationConcurrency: 3,
    approvalTimeoutMs: 600_000,
    classifier: 'rules',
    taskIdleCloseMs: 30 * 60_000,
  };
}

export function makeRegistry(): BotRegistry {
  return loadBots(`${repoRoot}/apps/server/test/fixtures/bots`, buildCatalog(repoRoot));
}

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

export async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

export async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
}

export function makeBot(overrides: Partial<BotManifest> = {}): BotManifest {
  return {
    id: 'test-bot',
    name: 'Test Bot',
    role: 'test',
    persona: 'bots/test-bot/persona.md',
    avatar: { emblem: 'crown', tone: 'gold' },
    skills: [],
    mcp: [],
    tools: { code: 'sandboxed', write: 'workspace-only' },
    model: 'default',
    can_delegate_to: [],
    routines: [],
    memory: { user: 'read', bot: 'read-write' },
    background: false,
    trading_guard: false,
    ...overrides,
  };
}

export function makeWatchRegistry():BotRegistry {
  const registry=makeRegistry();
  return new Registry([...registry.list(),makeBot({id:'advisor',name:'总顾问',panels:['watches']})],new Map([...registry.list().map(bot=>[bot.id,registry.personaText(bot.id)] as const),['advisor','总顾问']]),'');
}

// These roles exercise retained generic services without registering old roles in the product.
export function legacyServiceRegistry(): BotRegistry {
  const entries = [
    makeBot({ id: 'ceo', name: '总经理', permanent: true, can_delegate_to: ['analyst', 'cro'] }),
    makeBot({ id: 'analyst', name: '个股研究员', can_delegate_to: ['ceo'] }),
    makeBot({ id: 'mmo', name: '盯盘交易员', accepts_handoffs: ['watch'], panels: ['watches'] }),
    makeBot({ id: 'cio', name: '投研总监', routines: [{
      id: 'morning-briefing', title: '盘前简报', schedule: { cron: '30 8 * * 1-5', tz: 'Asia/Shanghai' },
      trading_days_only: true, prompt: '整理盘前数据与证据。',
    }] }),
    makeBot({ id: 'cro', name: '风控总监', routines: [{
      id: 'risk-review', title: '复盘简报', schedule: { cron: '30 16 * * 1-5', tz: 'Asia/Shanghai' },
      trading_days_only: true, prompt: '整理收盘风险及证据。',
    }] }),
  ];
  return new Registry(entries, new Map(entries.map(bot => [bot.id, bot.role])), '');
}
