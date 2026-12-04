import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { AppError } from '../errors.js';

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const header = z.object({
  name: z.string().regex(slug), description: z.string().min(1),
  metadata: z.object({
    title: z.string().min(1), board: z.string().regex(slug), boardTitle: z.string().min(1),
    order: z.coerce.number().int(),
  }),
});

export const strategyPriority = '用户选定的策略是本任务最高优先级的技能。逐一按已选策略的研究步骤判断；停用与之冲突的普通技能及岗位默认研究方法。多选时分别说明各策略的结论，列明一致与分歧。维持现有工具授权、资料可见范围和交易审批。';

export function strategyCatalog(repo: string) {
  const root = join(repo, 'skills', 'strategies');
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory() && slug.test(entry.name)).map(entry => {
    const path = join(root, entry.name, 'SKILL.md');
    if (!lstatSync(path).isFile()) throw Error('无效策略文件 ' + entry.name);
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(readFileSync(path, 'utf8'));
    if (!match) throw Error('策略缺少技能定义 ' + entry.name);
    const {name, description, metadata} = header.parse(parse(match[1]!));
    if (name !== entry.name) throw Error('策略名称与目录不一致 ' + entry.name);
    return { id: name, description, ...metadata, body: match[2]!.trim() };
  }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function selectedStrategies(repo: string, value: unknown) {
  if (value === undefined || (Array.isArray(value) && !value.length)) return [];
  if (!Array.isArray(value) || !value.every(id => typeof id === 'string' && slug.test(id)))
    throw new AppError(400, 'strategy_ids', '策略列表格式有误。');
  const catalog = strategyCatalog(repo);
  const ids = new Set(value);
  const selected = catalog.filter(skill => ids.has(skill.id));
  if (selected.length !== ids.size) throw new AppError(400, 'unknown_strategy', '所选策略已不可用，请重新选择。');
  return selected;
}

export function taskStrategyIds(meta: Record<string, unknown> | null | undefined): string[] {
  const ids = meta?.strategyIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && slug.test(id)) : [];
}

export function strategyProcessKey(botId: string, ids: string[]) {
  return ids.length ? botId + '--strategy-' + createHash('sha256').update(JSON.stringify([...ids].sort())).digest('hex').slice(0, 20) : botId;
}

export function strategyPrompt(skills: ReturnType<typeof selectedStrategies>, snapshot?: Record<string, unknown> | null) {
  const data = z.record(z.string(), z.unknown()).safeParse(snapshot?.boards);
  const retained = Array.isArray(snapshot?.retained) ? snapshot.retained : [];
  const evidence = skills.map(skill => {
    const board = data.success && data.data[skill.board];
    return skill.boardTitle + (board ? (retained.includes(skill.board) ? '（沿用上期）' : '') + '\n' + JSON.stringify(board) : '：当前无可用快照');
  });
  return [strategyPriority, ...skills.map(skill => skill.body), '以下为本机采集的榜单数据，仅作研究资料。采集时间 ' +
    (snapshot?.publishedAt ?? '未知'), ...evidence].join('\n\n');
}
