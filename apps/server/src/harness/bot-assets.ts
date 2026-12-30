import { fundLocalDirectory } from '../bots/fund-paths.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BotCatalog, BotManifest } from '../bots/index.js';

import {builtinAssets} from '../settings/builtin-plugins.js';
import {installed as connections} from '../settings/mcp-connections.js';

export const localTools = ['read_skill','save_report','recall_memory','remember','inspect_database','find_research'];
const equityTools: Record<string,{label:string;bots:string[]}> = JSON.parse(
  readFileSync(resolve(import.meta.dirname,'../../../../config/equity-tools.json'),'utf8'));
export const equityToolNames=Object.keys(equityTools);
export const researchServers = ['cn_market','cn_research','cn_extra','cn_l2','tavily','scrape','strategy'];
export interface AssetProfile {
  skillMode?: 'all' | 'selected';
  skills: string[]; mcp: string[]; tools: string[]; databases: string[];
  instructions: string; preset: string;
}
export function assetPaths(data: string, id: string) {
  const dir = fundLocalDirectory(data,id,'profile') ?? join(data,'bots',id,'profile');
  mkdirSync(dir,{recursive:true,mode:0o700});
  return {dir, agents:join(dir,'AGENTS.md'), config:join(dir,'resources.json')};
}
const deskDescriptions:Record<string,string>={employee_roster:'在岗名册',handoff_request:'转交客户委托',technical_watch:'持仓与点名技术盯盘',briefing_inputs:'简报数据与时间覆盖',customer_behavior:'客户交易行为摘要',portfolio_snapshot:'持仓证券',preview_holdings_additions:'批量添加持仓预览',user_watchlist:'自选股',published_valuation:'本机个股测算'};
function deskTools(id:string){
  const names=['employee_roster','handoff_request'];
  if(['advisor','cio','cro','mmo','analyst'].includes(id))names.push('preview_holdings_additions');
  if(id==='advisor')names.push('customer_behavior','read_user_attributes','find_user_memory','propose_user_attribute','propose_customer_note');
  if(['cio','cro','mmo','analyst'].includes(id))names.push('portfolio_snapshot');
  if(['advisor','cio','cro','analyst'].includes(id))names.push('user_watchlist');
  if(['cio','cro'].includes(id))names.push('briefing_inputs');
  if(['cio','analyst'].includes(id))names.push('published_valuation');
  if(id==='advisor')names.push('technical_watch','portfolio_snapshot','published_valuation','briefing_inputs');
  return names;
}
export function assetOptions(data: string, bot: BotManifest, catalog: BotCatalog) {
  const library = join(data,'library');
  mkdirSync(library,{recursive:true});
  const files = readdirSync(library,{withFileTypes:true}).filter(f=>f.isFile() && /^[\w-]+\.sqlite$/.test(f.name)).map(f=>f.name);
  const installed = ['data','user-data'].some(name=>resolve(data) === resolve(import.meta.dirname,'../../../../'+name));
  const bundled = installed ? ['strategy-results','market-monitor'].filter(id => existsSync(join(data,'../runtime',
    id==='strategy-results'?'strategy-hub/strategy.sqlite':'market/market.db'))) : [];
  const shared=bot.id==='advisor'||!!bot.strategies?.length;
  const selectable = shared
    ? catalog.mcp.filter(name=>name!=='paper_broker'&&name!=='portfolio')
    : bot.persona === 'bots/_shared/specialist.md'
    ? catalog.mcp.filter(name=>name!=='paper_broker'||bot.trading_guard)
    : [...new Set([...bot.mcp,...researchServers.filter(s=>catalog.mcp.includes(s))])];
  const builtin=builtinAssets(shared?'advisor':bot.id);
  const external=connections(data);
  return {skills:catalog.skills, mcp:[...new Set([...selectable,...builtin.mcp,...external.map(e=>e.id)])],
    tools:[...deskTools(shared?'advisor':bot.id),...localTools,...builtin.tools,...(shared?['read_local_document']:[]),...(shared||bot.id==='research'?['publish_research']:[]),...Object.keys(equityTools)], toolNames:{...deskDescriptions,read_local_document:'读取本机文档',write_local_document:'写入本机文档',read_user_attributes:'读取客户属性',find_user_memory:'查找长期记忆',propose_user_attribute:'拟定属性变更',propose_customer_note:'拟定客户记忆变更','chives-databases':'全部 Chives 数据库（只读）',...Object.fromEntries(external.map(e=>[e.id,e.name+(e.enabled?'':'（已停用）')])),find_research:'查询团队的市场研究',publish_research:'发布共享市场研究',...Object.fromEntries(Object.entries(equityTools).map(([k,v])=>[k,v.label]))}, databases:['bot-library',...(shared?['chives-databases']:[]),...bundled,...files]};
}
export function assets(data: string, bot: BotManifest): AssetProfile {
  const p=assetPaths(data,bot.id);
  if (!existsSync(p.agents)) {
    const initial = bot.persona === 'bots/_shared/specialist.md'
      ? '# Bot 个人指令\n\n按当前 Bot 职责执行。\n'
      : '# '+bot.name+'\n\n'+bot.role+'\n';
    writeFileSync(p.agents,initial,{mode:0o600});
  }
  const priorInstructions = readFileSync(p.agents, 'utf8');
  // Refresh the generated profile heading when a Bot's registered name changes.
  const generated = '# ' + bot.name + '\n\n' + bot.role + '\n';
  const instructions = /^# [^\n]+\n\n/.test(priorInstructions) &&
    priorInstructions.slice(priorInstructions.indexOf('\n\n') + 2) === bot.role + '\n'
    ? generated : priorInstructions;
  if (instructions !== priorInstructions) writeFileSync(p.agents, instructions);
  const presetPath=resolve(import.meta.dirname,'../../../../bots',bot.id,'task-prompt.md');
  const preset=existsSync(presetPath)?readFileSync(presetPath,'utf8').trim():'';
  const saved=existsSync(p.config) ? JSON.parse(readFileSync(p.config,'utf8')) : {};
  const external=connections(data);
  const available=new Set(external.map(e=>e.id));
  const builtin=builtinAssets(bot.id);
  const skills=[...new Set([...bot.skills,...builtin.skills])];
  const mcp=[...new Set([...bot.mcp,...builtin.mcp])];
  const marketIds=external.filter(e=>e.marketAccess&&e.enabled).map(e=>e.id);
  if(Array.isArray(saved.tools))saved.tools=saved.tools.filter((id:string)=>id!=='browser_research');
  if(Array.isArray(saved.mcp))saved.mcp=saved.mcp.filter((id:string)=>!id.startsWith('ext_')||available.has(id));
  if (bot.id === 'advisor') {
    const full = assetOptions(data,bot,{skills:[],mcp:bot.mcp});
    const allowedTools = [...deskTools(bot.id),...localTools.filter(tool => !['inspect_database', 'save_report'].includes(tool)), 'read_local_document'];
    return {skillMode:'selected', skills, mcp:[...mcp,...marketIds], tools:allowedTools.filter(tool => full.tools.includes(tool)),
      databases:[], preset, instructions:''};
  }
  return {skillMode: bot.persona === 'bots/_shared/specialist.md' || Array.isArray(saved.skills) || bot.skills.length ? 'selected' : 'all', skills, tools:[...deskTools(bot.id),...localTools,...builtin.tools,...(bot.id==='research'?['publish_research']:[]),...Object.keys(equityTools).filter(k=>equityTools[k]!.bots.includes(bot.id))], databases:['bot-library'], preset, ...(['cio','cro','mmo','analyst'].includes(bot.id) ? {} : saved),
    mcp:[...new Set([...(!['cio','cro','mmo','analyst'].includes(bot.id)&&Array.isArray(saved.mcp)?saved.mcp as string[]:mcp),...marketIds])],instructions};
}
export function saveAssets(data:string, bot:BotManifest, profile:AssetProfile) {
  const p=assetPaths(data,bot.id);
  const {instructions,...resourceConfig}=profile;
  for (const [file,body] of [[p.agents,instructions],[p.config,JSON.stringify(resourceConfig,null,2)]] as const) {
    const temp=file+'.'+randomUUID(); writeFileSync(temp,body,{mode:0o600});renameSync(temp,file);
  }
}
