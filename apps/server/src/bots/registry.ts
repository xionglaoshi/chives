/** Loads every bot manifest, validates it against the repository catalog, and exposes persona text. */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { BotLoadError, type BotLoadIssue } from './errors.js';
import { parseBotManifest } from './manifest.js';
import { botHasWatches, type BotCatalog, type BotManifest } from './types.js';
import { fundCatalog, type FundStrategy } from '../strategies/catalog.js';

/** The bot users land on first. */
export const DEFAULT_ENTRY_BOT_ID = 'advisor';

export class BotRegistry {
  private ordered: readonly BotManifest[];
  private byId: ReadonlyMap<string, BotManifest>;
  private personas: ReadonlyMap<string, string>;
  private originalTargets=new Map<string,string[]>();
  private customIds = new Set<string>();
  private archived = new Map<string,string>();
  isOfficial(id:string){return this.byId.has(id)&&!this.customIds.has(id)}
  replaceCustom(rows:{manifest:BotManifest,persona:string}[], names:Record<string,string>){
    const official=this.list().filter(b=>this.isOfficial(b.id));
    const accepted=rows.filter(r=>!this.isOfficial(r.manifest.id));
    const personas=new Map(official.map(b=>[b.id,this.personas.get(b.id)!]));
    for(const row of accepted)personas.set(row.manifest.id,row.persona);
    this.customIds=new Set(accepted.map(r=>r.manifest.id));
    const all=[...official,...accepted.map(r=>r.manifest)];
    this.ordered=all.map(bot=>{
      if(!this.customIds.has(bot.id)&&!this.originalTargets.has(bot.id))this.originalTargets.set(bot.id,bot.can_delegate_to);
      const original=this.originalTargets.get(bot.id);
      const targets=original?[...original,...this.customIds]:all.map(b=>b.id);
      return {...bot,can_delegate_to:[...new Set(targets)].filter(id=>id!==bot.id)};
    });
    this.byId=new Map(this.ordered.map(b=>[b.id,b]));
    this.personas=personas;
    this.archived=new Map(Object.entries(names));
  }
  private sharedRules: string;
  private personaOverride?: (id: string) => string | undefined;

  setPersonaOverride(read: (id: string) => string | undefined): void {
    this.personaOverride = read;
  }
  private hired: ReadonlySet<string> | undefined;

  /** Resolve a sender or task owner, including archived records from retired roles. */
  nameFor(id: string): string {
    const current = this.get(id);
    if (current) return current.name;
    switch (id) {
      case 'operator': return '总顾问';
      case 'expert': return '投资专家';
      case 'zhushenglang': return '主升浪研究员';
      default: return this.archived.get(id) ?? '历史 Bot';
    }
  }

  isPermanent(id: string): boolean {
    return this.byId.has(id) && (id === DEFAULT_ENTRY_BOT_ID || this.get(id)?.permanent === true);
  }

  residents(): BotManifest[] {
    return this.list().filter(bot => this.isPermanent(bot.id))
      .sort((a, b) => (a.meeting_order ?? Infinity) - (b.meeting_order ?? Infinity));
  }

  active(): BotManifest[] {
    return this.list().filter(bot => this.isHired(bot.id));
  }

  setHired(ids: readonly string[]): void {
    this.hired = new Set(ids);
  }

  isHired(id: string): boolean {
    return this.byId.has(id) && (this.isPermanent(id) || this.hired === undefined || this.hired.has(id));
  }

  constructor(
    manifests: readonly BotManifest[],
    personas: ReadonlyMap<string, string>,
    sharedRules: string,
  ) {
    // Display order: the default entry (`ceo`) first, then other conversational bots, background colleagues last.
    const rank = (manifest: BotManifest): number =>
      manifest.id === DEFAULT_ENTRY_BOT_ID ? 0 : manifest.background ? 2 : 1;
    const managers=manifests.filter(manifest=>manifest.id!==DEFAULT_ENTRY_BOT_ID&&manifest.strategies?.length);
    this.ordered = manifests.map(manifest=>manifest.id===DEFAULT_ENTRY_BOT_ID
      ? {...manifest,strategies:[...new Set(managers.flatMap(bot=>bot.strategies??[]))],
        can_delegate_to:[...new Set([...manifest.can_delegate_to,...managers.map(bot=>bot.id)])]}
      : manifests.some(m=>m.id===DEFAULT_ENTRY_BOT_ID)&&managers.includes(manifest)
        ? {...manifest,can_delegate_to:[...new Set([...manifest.can_delegate_to,DEFAULT_ENTRY_BOT_ID,...managers.map(m=>m.id)])].filter(id=>id!==manifest.id)}
        : manifest).sort((left, right) => rank(left) - rank(right));
    this.byId = new Map(this.ordered.map((manifest) => [manifest.id, manifest]));
    this.personas = personas;
    this.sharedRules = sharedRules;
  }

  registerFund(manifest: BotManifest, persona: string): void {
    if (this.byId.has(manifest.id) || this.ordered.some(bot=>bot.name===manifest.name)) {
      throw Error('基金 Bot 的 ID 或名称已被占用');
    }
    const advisor=this.byId.get(DEFAULT_ENTRY_BOT_ID);
    const next=advisor ? {...advisor,
      strategies:[...new Set([...(advisor.strategies??[]),...(manifest.strategies??[])])],
      can_delegate_to:[...new Set([...advisor.can_delegate_to,manifest.id])],
    } : undefined;
    if (next) this.originalTargets.set(next.id, next.can_delegate_to.filter(id=>!this.customIds.has(id)));
    const targets=next?next.can_delegate_to.filter(id=>!this.customIds.has(id)&&id!==manifest.id&&this.byId.get(id)?.strategies?.length):[];
    this.ordered=[...this.ordered.map(bot=>{
      if(next&&bot.id===next.id)return next;
      if(!targets.includes(bot.id))return bot;
      const can_delegate_to=[...new Set([...bot.can_delegate_to,manifest.id])];
      this.originalTargets.set(bot.id,can_delegate_to.filter(id=>!this.customIds.has(id)));
      return {...bot,can_delegate_to};
    }),next?{...manifest,can_delegate_to:[...new Set([...manifest.can_delegate_to,next.id,...targets])]}:manifest];
    this.byId=new Map(this.ordered.map(bot=>[bot.id,bot]));
    this.personas=new Map([...this.personas,[manifest.id,persona]]);
  }

  renameFund(id:string,name:string):void {
    const bot=this.byId.get(id);
    if(!bot||id===DEFAULT_ENTRY_BOT_ID)throw Error('未登记基金 Bot');
    const next={...bot,name};
    this.ordered=this.ordered.map(b=>b.id===id?next:b);
    this.byId=new Map(this.byId).set(id,next);
  }

  updateFundPersona(id:string,persona:string):void {
    if(!this.byId.get(id)?.strategies?.length||id===DEFAULT_ENTRY_BOT_ID)throw Error('未登记基金 Bot');
    const next=new Map(this.personas);
    next.set(id,persona);
    this.personas=next;
  }

  replaceWith(next: BotRegistry): void {
    this.originalTargets = new Map(next.originalTargets);
    this.customIds = next.customIds;
    this.archived = next.archived;
    this.ordered = next.ordered;
    this.byId = next.byId;
    this.personas = next.personas;
    this.sharedRules = next.sharedRules;
  }

  list(): readonly BotManifest[] {
    return this.ordered;
  }

  get(id: string): BotManifest | undefined {
    return this.byId.get(id);
  }

  defaultRoleText(id: string): string {
    const persona = this.personas.get(id);
    if (persona === undefined) throw new Error(`unknown bot id: ${id}`);
    return persona;
  }

  roleText(id: string): string {
    const original = this.defaultRoleText(id);
    return this.personaOverride?.(id) ?? original;
  }

  /** Shared rules first, then the effective Bot persona. */
  personaText(id:string,role=this.roleText(id)):string {
    return `${this.sharedRules.trimEnd()}\n\n${role.trimEnd()}\n`;
  }

  /** First body paragraph of this bot's persona, excluding headings. */
  personaSummary(id: string): string {
    const persona = this.personas.get(id);
    if (persona === undefined) throw new Error(`unknown bot id: ${id}`);
    return firstParagraph(persona);
  }
}

/** The first paragraph after the persona title; headings and blank lines are skipped. */
export function firstParagraph(text: string): string {
  const lines: string[] = [];
  let started = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!started) {
      if (line === '' || line.startsWith('#')) continue;
      started = true;
      lines.push(line);
      continue;
    }
    if (line === '') break;
    lines.push(line);
  }
  return lines.join('\n');
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readPersona(
  botFile: string,
  manifest: BotManifest,
  repoRoot: string,
  issues: BotLoadIssue[],
): string | undefined {
  const configured = isAbsolute(manifest.persona)
    ? manifest.persona
    : resolve(repoRoot, manifest.persona);
  const local = resolve(dirname(botFile), manifest.persona);
  const path = isFile(configured) ? configured : isFile(local) ? local : configured;
  if (!isFile(path)) {
    issues.push({
      file: botFile,
      message: `persona file not found: ${path} (configured as "${manifest.persona}")`,
    });
    return undefined;
  }
  return readFileSync(path, 'utf8');
}

export function loadBots(botsDir: string, catalog: BotCatalog, fundStrategies?: readonly FundStrategy[], instanceIds:ReadonlySet<string>=new Set()): BotRegistry {
  const root = resolve(botsDir);
  const repoRoot = dirname(root);
  const issues: BotLoadIssue[] = [];

  const sharedPath = join(root, '_shared', 'rules.md');
  let sharedRules = '';
  if (!isFile(sharedPath)) {
    issues.push({ file: sharedPath, message: 'shared rules file not found' });
  } else {
    sharedRules = readFileSync(sharedPath, 'utf8');
  }

  let directoryNames: string[];
  try {
    directoryNames = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !instanceIds.has(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new BotLoadError([{ file: root, message: `cannot read bots directory: ${message}` }]);
  }

  const skillSet = new Set(catalog.skills);
  const mcpSet = new Set(catalog.mcp);
  const manifests: BotManifest[] = [];
  const personas = new Map<string, string>();
  const seenIds = new Map<string, string>();
  const filesById = new Map<string, string>();
  const parsedIds = new Set<string>();

  for (const directory of directoryNames) {
    const botFile = join(root, directory, 'bot.yaml');
    if (!isFile(botFile)) {
      issues.push({ file: botFile, message: 'bot.yaml not found' });
      continue;
    }

    let manifest: BotManifest;
    try {
      manifest = parseBotManifest(readFileSync(botFile, 'utf8'), botFile);
    } catch (error) {
      if (error instanceof BotLoadError) issues.push(...error.issues);
      else issues.push({ file: botFile, message: error instanceof Error ? error.message : String(error) });
      continue;
    }

    parsedIds.add(manifest.id);
    const duplicateOf = seenIds.get(manifest.id);
    if (duplicateOf !== undefined) {
      issues.push({
        file: botFile,
        message: `duplicate id "${manifest.id}" (already defined in ${duplicateOf})`,
      });
      continue;
    }
    seenIds.set(manifest.id, botFile);
    filesById.set(manifest.id, botFile);

    for (const skill of manifest.skills) {
      if (!skillSet.has(skill)) {
        issues.push({ file: botFile, message: `unknown skill "${skill}" (missing from skills/)` });
      }
    }
    for (const server of manifest.mcp) {
      if (!mcpSet.has(server)) {
        issues.push({ file: botFile, message: `unknown MCP "${server}" (not in the in-use overlay list)` });
      }
    }
    if (manifest.mcp.includes('paper_broker') && manifest.trading_guard !== true) {
      issues.push({
        file: botFile,
        message: 'trading_guard must be true when paper_broker is in mcp',
      });
    }

    const persona = readPersona(botFile, manifest, repoRoot, issues);
    if (persona !== undefined) personas.set(manifest.id, persona);
    manifests.push(manifest);
  }

  if(parsedIds.has('advisor')){
    const registered=fundStrategies??fundCatalog(repoRoot);
    const strategies=new Map(registered.map(spec=>[spec.botId,spec]));
    const managers=manifests.filter(b=>b.id!=='advisor');
    for(const bot of managers){
      const spec=strategies.get(bot.id),file=filesById.get(bot.id)!;
      if(bot.permanent||bot.strategies?.length!==1||bot.strategies[0]!==spec?.id||
        (bot.id==='wave_fund'&&bot.strategies[0]!=='zhushenglang'))
        issues.push({file,message:'基金经理必须按需克隆并绑定已登记的专属策略'});
      if(spec&&(bot.name!==spec.name||!bot.panels?.includes(`strategy:${spec.id}`)))
        issues.push({file,message:'基金经理中文名及策略工作台必须与策略目录一致'});
      if(!personas.get(bot.id)?.trim())issues.push({file,message:'基金经理需要独立的人格设定'});
    }
    for(const {id,botId} of registered)if(!managers.some(bot=>bot.id===botId))
      issues.push({file:join(repoRoot,'config','fund-strategies.json'),message:'策略缺少基金经理模板 '+id});
  }
  const owners = new Map<string, string>();
  for (const manifest of manifests) {
    for (const intent of manifest.accepts_handoffs ?? []) {
      const previous = owners.get(intent);
      if (previous || (intent === 'watch' && !botHasWatches(manifest))) {
        issues.push({file: filesById.get(manifest.id)!, message: previous
          ? `handoff "${intent}" already belongs to ${previous}` : 'watch handoffs require the trading desk'});
      }
      owners.set(intent, manifest.id);
    }
    for (const target of manifest.can_delegate_to) {
      if (target === manifest.id) {
        issues.push({
          file: filesById.get(manifest.id) ?? join(root, manifest.id, 'bot.yaml'),
          message: `can_delegate_to must not reference itself ("${target}")`,
        });
      } else if (!parsedIds.has(target)) {
        issues.push({
          file: filesById.get(manifest.id) ?? join(root, manifest.id, 'bot.yaml'),
          message: `can_delegate_to references unknown bot "${target}"`,
        });
      }
    }
  }

  if (issues.length > 0) throw new BotLoadError(issues);
  return new BotRegistry(manifests, personas, sharedRules);
}
