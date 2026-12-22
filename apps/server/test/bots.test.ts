import {officialFixtureBots} from './support.js';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  BotLoadError,
  buildCatalog,
  loadBots,
  parseBotManifest,
  type BotManifest,
} from '../src/bots/index.js';
import { fundCatalog } from '../src/strategies/catalog.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const catalog = buildCatalog(repoRoot);
const botsDir = join(repoRoot, 'apps/server/test/fixtures/bots');

it('rejects strategy registrations without verifiable rules, documentation or a matching Bot workbench', () => {
  const root=mkdtempSync(join(tmpdir(),'chives-strategy-catalog-'));
  const official=fundCatalog(repoRoot), base=official.find(spec=>spec.id==='ma')!;
  const path=join(root,'config','fund-strategies.json');
  const mechanical={version:'v1',metrics:{price:{kind:'close'}},
    observe:[{left:'price',op:'gte',right:10}],buy:[{left:'price',op:'gte',right:12}],
    sell:[{left:'price',op:'lt',right:10}],rank:{metric:'price',order:'descending'}};
  const configured={...base,id:'new_rules',botId:'new_rules_fund',mechanical,
    reviewFocus:{title:'规则复盘',metrics:{price:'复权收盘'}}};
  try{
    mkdirSync(join(root,'config'));
    const cases: ReadonlyArray<readonly [unknown,RegExp]> = [
      [{...configured,mechanical:undefined},/没有可执行规则/],
      [{...configured,sources:[]},/sources/],
      [{...configured,rules:'  '},/rules/],
      [{...configured,reviewFocus:base.reviewFocus},/机械指标缺少/],
      [{...configured,id:base.id},/不能覆盖现有执行器/],
    ];
    for(const [row,reason] of cases){
      writeFileSync(path,JSON.stringify([row]));
      expect(()=>fundCatalog(root)).toThrow(reason);
    }
    writeFileSync(path,JSON.stringify([configured]));
    expect(fundCatalog(root)[0]?.id).toBe(configured.id);
    writeFileSync(path,JSON.stringify(official));
    const copied=join(root,'bots');
    cpSync(officialFixtureBots(),copied,{recursive:true});
    const template=join(copied,'ma_fund','bot.yaml');
    const original=readFileSync(template,'utf8');
    writeFileSync(template,original.replace('name: 起航者','name: 另一位').replace('panels: [strategy:ma]','panels: []'));
    expect(()=>loadBots(copied,catalog)).toThrow(/ma_fund\/bot.yaml.*中文名及策略工作台/);
    writeFileSync(template,original);
    writeFileSync(join(copied,'ma_fund','persona.md'),'   \n');
    expect(()=>loadBots(copied,catalog)).toThrow(/ma_fund\/bot.yaml.*独立的人格设定/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('ships a distinct portrait for every official Bot and represents both men and women among fund managers', () => {
  const officialBots = loadBots(officialFixtureBots(), catalog).list();
  const portraitsDir = join(repoRoot, 'apps/web/public/bot-portraits');
  const portraits: Array<{ id: string; group: string }> = JSON.parse(
    readFileSync(join(portraitsDir, 'catalog.json'), 'utf8'),
  );
  const imageOwners = new Map<string, string>();
  const fundPortraitGroups = new Set<string>();

  for (const bot of officialBots) {
    const portrait = portraits.find((entry) => entry.id === bot.portrait_id);
    expect(portrait, `${bot.id} must use a portrait from the catalog`).toBeDefined();
    const image = readFileSync(join(portraitsDir, `${portrait!.id}.webp`));
    const hash = createHash('sha256').update(image).digest('hex');
    expect(imageOwners.get(hash), `${bot.id} shares its portrait with another official Bot`).toBeUndefined();
    imageOwners.set(hash, bot.id);
    if (bot.id !== 'advisor') fundPortraitGroups.add(portrait!.group);
  }

  expect(fundPortraitGroups).toEqual(new Set(['man', 'woman']));
});

describe('buildCatalog', () => {
  it('discovers all installed skills and MCP names from in-use overlays', () => {
    expect(catalog.skills).toContain('earnings-analysis');
    expect(catalog.skills).toContain('research-conventions');
    expect(catalog.mcp).toContain('cn_data');
    expect(catalog.mcp).not.toContain('paper_broker');
    expect(catalog.mcp).toContain('cn_watch');
    expect(catalog.mcp).not.toContain('fmp');
    expect(catalog.mcp).not.toContain('openbb');
    expect(catalog.mcp).not.toContain('x');
    expect(catalog.mcp).not.toContain('trading_guard');
  });
});

describe('loadBots', () => {
  const registry = loadBots(botsDir, catalog);

  it('loads the five isolated test manifests', () => {
    expect(registry.list().map((bot) => bot.id).sort()).toEqual([
      'equity-analyst',
      'expert',
      'report-builder',
      'research',
      'zhushenglang',
    ]);
    for (const bot of registry.list()) {
      expect(registry.get(bot.id)).toBe(bot);
    }
  });

  it('keeps the declared capability and permission shape', () => {
    const expert = registry.get('expert') as BotManifest;
    expect(expert.avatar).toEqual({ emblem: 'crown', tone: 'gold' });
    expect(expert.mcp).toContain('portfolio');
    expect(expert.trading_guard).toBe(true);
    expect(expert.background).toBe(false);
    expect(expert.can_delegate_to).toEqual([
      'equity-analyst',
      'research',
      'report-builder',
    ]);
    expect(expert.routines).toEqual([
      {
        id: 'premarket-brief',
        title: '盘前简报',
        schedule: { cron: '30 8 * * 1-5', tz: 'Asia/Shanghai' },
        trading_days_only: true,
        prompt: expect.stringContaining('按 morning-note 技能出盘前简报'),
      },
    ]);
    expect(expert.panels).toEqual(['market', 'portfolio', 'watches']);
    expect(registry.get('equity-analyst')?.panels).toBeUndefined();

    expect(registry.get('data-prep')).toBeUndefined();

    const zhushenglang = registry.get('zhushenglang') as BotManifest;
    expect(zhushenglang.name).toBe('主升浪');
    expect(zhushenglang.panels).toEqual(['strategy:zhushenglang']);
    expect(zhushenglang.watches).toBe(true);
    expect(zhushenglang.strategies).toEqual(['zhushenglang']);
    expect(zhushenglang.mcp).toEqual(['cn_market', 'strategy']);
    expect(zhushenglang.skills).toEqual([
      'factor-research',
      'zhushenglang',
      'stock-analysis',
      'research-conventions',
      'watch-briefing',
    ]);
    expect(zhushenglang.can_delegate_to).toEqual(['equity-analyst']);
    expect(zhushenglang.routines.map((routine) => routine.id)).toEqual(['surge-post-close']);
    const skillPath = join(repoRoot, 'skills/zhushenglang/SKILL.md');
    expect(existsSync(skillPath)).toBe(true);
    expect(readFileSync(skillPath, 'utf8')).not.toMatch(
      /cn_get_|mkt_get_|\bfmp_|\bob_|\bhub_|\byf_/
    );

    const reportBuilder = registry.get('report-builder') as BotManifest;
    expect(reportBuilder.mcp).toEqual([]);
    expect(reportBuilder.background).toBe(true);
  });

  it('concatenates shared rules first, then the bot persona', () => {
    const shared = readFileSync(join(botsDir, '_shared', 'rules.md'), 'utf8').trimEnd();
    const persona = readFileSync(join(botsDir, 'expert', 'persona.md'), 'utf8').trimEnd();
    const text = registry.personaText('expert');

    expect(text.startsWith(shared)).toBe(true);
    expect(text.endsWith(`${persona}\n`)).toBe(true);
    expect(text.indexOf(shared)).toBeLessThan(text.indexOf(persona));
    expect(() => registry.personaText('missing')).toThrow(/unknown bot id/);
  });
});

const badCases: ReadonlyArray<readonly [string, RegExp]> = [
  ['unknown-field', /unknown field "unexpected"/],
  ['missing-field', /missing field "role"/],
  ['duplicate-id', /duplicate id "duplicate-bot"/],
  ['missing-persona', /persona file not found/],
  ['unknown-skill', /unknown skill "not-a-skill"/],
  ['unknown-mcp', /unknown MCP "not_an_mcp"/],
  ['missing-delegate', /unknown bot "ghost"/],
  ['self-delegate', /must not reference itself/],
  ['bad-emblem', /invalid emblem "unicorn"/],
  ['bad-tone', /invalid tone "purple"/],
  ['unknown-panel', /invalid panel/i],
  ['paper-without-guard', /trading_guard must be true/],
];

function copyBadFixture(name: string): { botsDir: string; cleanup: () => void } {
  const fixtureDir = join(repoRoot, 'apps/server/test/fixtures/bots-bad', name);
  const root = mkdtempSync(join(tmpdir(), `chives-bad-${name}-`));
  const botsDir = join(root, 'bots');
  mkdirSync(botsDir, { recursive: true });
  if (existsSync(join(fixtureDir, 'bot.yaml'))) {
    cpSync(fixtureDir, join(botsDir, name), { recursive: true });
  } else {
    for (const child of readdirSync(fixtureDir, { withFileTypes: true })) {
      if (child.isDirectory()) cpSync(join(fixtureDir, child.name), join(botsDir, child.name), { recursive: true });
    }
  }
  mkdirSync(join(botsDir, '_shared'), { recursive: true });
  writeFileSync(join(botsDir, '_shared', 'rules.md'), '# shared rules fixture\n', 'utf8');
  return { botsDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe('strategy panels', () => {
  it('rejects a strategy panel whose id is not in strategies', () => {
    const text = readFileSync(join(botsDir, 'zhushenglang', 'bot.yaml'), 'utf8').replace(
      'strategy:zhushenglang',
      'strategy:other'
    );
    expect(() => parseBotManifest(text, 'bots/test/bot.yaml')).toThrow(
      /strategy:other.*不在 strategies 列表中/
    );
  });

  it('accepts the shipped strategy panel', () => {
    const manifest = parseBotManifest(
      readFileSync(join(botsDir, 'zhushenglang', 'bot.yaml'), 'utf8'),
      'bots/zhushenglang/bot.yaml'
    );
    expect(manifest.panels).toContain('strategy:zhushenglang');
  });
});

describe('loadBots rejects bad manifests', () => {
  for (const [name, expected] of badCases) {
    it(`reports ${name} with a file path`, () => {
      const fixture = copyBadFixture(name);
      let thrown: unknown;
      try {
        loadBots(fixture.botsDir, catalog);
      } catch (error) {
        thrown = error;
      } finally {
        fixture.cleanup();
      }

      expect(thrown).toBeInstanceOf(BotLoadError);
      const error = thrown as BotLoadError;
      expect(error.message).toMatch(expected);
      expect(error.message).toContain('bot.yaml');
      for (const issue of error.issues) {
        expect(issue.file.length).toBeGreaterThan(0);
      }
    });
  }
});
