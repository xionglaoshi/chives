import {legacyBriefingPrompt, morningId, morningRoutineId, reviewId} from './initial-briefing.js';
/** Manifest sync plus the wall-clock scheduler that turns due routines into tasks. */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { BotManifest, BotRegistry } from '../bots/index.js';
import type { Orchestrator } from '../orchestrator.js';
import { readProactiveSettings } from '../proactive-settings.js';
import { transaction } from '../store/db.js';
import type { RoutineRecord, RoutineSchedule, Store } from '../store/index.js';
import { shanghaiDayKey } from '../time.js';
import { describeCron, nextCronRun, validateCron } from './cron.js';
import {
  MAX_PROMPT_CHARS,
  MAX_TITLE_CHARS,
  RoutineValidationError,
  parseSchedule,
} from './types.js';

export const TICK_INTERVAL_MS = 30_000;
export const MISSED_GRACE_MS = 15 * 60_000;
const BRIEFING_RETRY_MS = 60_000;
const execFileAsync = promisify(execFile);
type BriefingAttempt = {taskId:string; dueAt:string|null};

export function macHasFullWake(ioreg: string): boolean {
  const flags = /^\s*"System Capabilities"\s*=\s*(\d+)\s*$/m.exec(ioreg);
  // XNU enables kIOPMSystemCapabilityGraphics (0x02) on a full wake.
  return flags !== null && (Number(flags[1]) & 0x02) !== 0;
}

async function canStartBriefing(): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  try {
    const {stdout} = await execFileAsync('/usr/sbin/ioreg', ['-n','IOPMrootDomain','-d','1','-r'],
      {timeout:2000,maxBuffer:256*1024});
    return macHasFullWake(stdout);
  } catch {
    return false;
  }
}

export interface RoutineServiceOptions {
  registry: BotRegistry;
  store: Store;
  orchestrator: Orchestrator;
  now: () => Date;
  repoRoot: string;
  tickMs?: number;
  canStartBriefing?: () => boolean | Promise<boolean>;
  /** Injected in tests; defaults to `config/trade_calendar.json`. */
  tradingDays?: ReadonlySet<string>;
  /** Quiet logger; defaults to console. Tests pass a no-op. */
  log?: (message: string, detail?: unknown) => void;
}

function routineIdFor(botId: string, sourceId: string): string {
  return `manifest:${botId}:${sourceId}`;
}

export function loadTradingDays(repoRoot: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(process.env.CHIVES_TRADING_CALENDAR || join(repoRoot, 'config', 'trade_calendar.json'), 'utf8'),
    );
    if (Array.isArray(raw)) {
      return new Set(raw.filter((entry): entry is string => typeof entry === 'string'));
    }
  } catch {
    // A missing calendar degrades to "no trading days"; the scheduler still runs
    // routines without `trading_days_only`.
  }
  return new Set();
}

export function computeNextRun(
  schedule: RoutineSchedule,
  after: Date,
): Date | null {
  if (schedule.kind === 'once') {
    const at = new Date(schedule.at);
    return at.getTime() > after.getTime() ? at : null;
  }
  if (schedule.kind === 'every') {
    const step = schedule.minutes * 60_000;
    return new Date((Math.floor(after.getTime() / step) + 1) * step);
  }
  const parsed = validateCron(schedule.expression);
  return nextCronRun(parsed, schedule.tz, after);
}

export function describeSchedule(schedule: RoutineSchedule): string {
  if (schedule.kind === 'every') return `每 ${schedule.minutes} 分钟`;
  if (schedule.kind === 'once') {
    return `一次性 · ${schedule.at.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}`;
  }
  return describeCron(validateCron(schedule.expression), schedule.tz);
}

export interface CreateRoutineInput {
  title: string;
  schedule: unknown;
  prompt: string;
  tradingDaysOnly?: boolean;
}

export class RoutineService {
  private readonly registry: BotRegistry;
  private readonly store: Store;
  private readonly orchestrator: Orchestrator;
  private readonly now: () => Date;
  private tradingDays: ReadonlySet<string>;
  private readonly tickMs: number;
  private readonly log: (message: string, detail?: unknown) => void;
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;
  private readonly awake: NonNullable<RoutineServiceOptions['canStartBriefing']>;

  constructor(options: RoutineServiceOptions) {
    this.registry = options.registry;
    this.store = options.store;
    this.orchestrator = options.orchestrator;
    this.now = options.now;
    this.awake = options.canStartBriefing ?? canStartBriefing;
    this.tradingDays = options.tradingDays ?? loadTradingDays(options.repoRoot);
    this.tickMs = options.tickMs ?? TICK_INTERVAL_MS;
    this.log = options.log ?? ((message, detail) => console.log(message, detail ?? ''));
  }

  start(): void {
    this.syncManifest();
    this.refreshNextRuns();
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.tick().catch((error: unknown) => this.log('routine tick failed', error));
    }, this.tickMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Manifest routines are upserted; the DB keeps each routine's enabled switch. */
  syncManifest(): void {
    const now = this.now().toISOString();
    for (const bot of this.registry.list()) {
      for (const routine of bot.routines) {
        const canonical = routineIdFor(bot.id, routine.id);
        if ([morningId, reviewId].includes(canonical) && !this.registry.isHired(bot.id)) continue;
        let id = canonical;
        let prompt = routine.prompt;
        if (canonical === morningId) {
          let bound = this.store.settings.get<string>('desk.morningRoutineId');
          if (!bound) {
            const legacy = this.list(bot.id).find(row => row.source === 'user' &&
              (row.prompt.startsWith('生成每日投研简报，投递到 Chives Bot 消息。') ||
               row.title === '每日投研简报' && row.schedule.kind === 'cron' && row.schedule.expression === '0 9 * * 1-5'));
            bound = legacy?.id ?? canonical;
            if (legacy) {
              const original = legacyBriefingPrompt('').trim();
              const custom = legacy.prompt.startsWith(original) ? legacy.prompt.slice(original.length).trim() : '';
              if (custom) this.store.settings.set('desk.morningAdditions', custom);
              const edited = !legacy.prompt.startsWith(original) || legacy.title !== '每日投研简报' ||
                legacy.schedule.kind !== 'cron' || legacy.schedule.expression !== '0 9 * * 1-5' ||
                legacy.schedule.tz !== 'Asia/Shanghai' || legacy.tradingDaysOnly;
              if (edited) this.store.settings.set('routine.override:'+bound,'edited');
              this.store.db.prepare("UPDATE routines SET source='manifest' WHERE id=?").run(bound);
            }
            this.store.settings.set('desk.morningRoutineId',bound);
          }
          id = bound;
          const additions = this.store.settings.get<string>('desk.morningAdditions');
          if (additions) prompt += '\n'+additions;
        }
        if (this.store.settings.get(`routine.override:${id}`)) continue;
        let schedule: RoutineSchedule;
        try {
          schedule = parseSchedule(routine.schedule);
        } catch (error) {
          this.log(`routine ${routine.id} of bot ${bot.id} has an invalid schedule`, error);
          continue;
        }
        const next = computeNextRun(schedule, this.now());
        this.store.routines.upsertManifest({
          id,
          botId: bot.id,
          source: 'manifest',
          title: routine.title,
          schedule,
          prompt,
          tradingDaysOnly: routine.trading_days_only === true,
          // The setup card enables the first morning briefing after confirmation.
          // The repository preserves the switch for an existing or migrated routine.
          enabled: canonical !== morningId && routine.enabled !== false,
          createdAt: now,
          nextRunAt: next === null ? null : next.toISOString(),
        });
      }
    }
  }

  private refreshNextRuns(): void {
    const now = this.now();
    for (const routine of this.store.routines.list()) {
      if (routine.nextRunAt !== null) continue;
      const next = computeNextRun(routine.schedule, now);
      this.store.routines.setNextRun(routine.id, next === null ? null : next.toISOString());
    }
  }

  useTradingDays(days: readonly string[]): void {
    if (days.length) this.tradingDays = new Set(days);
  }

  isTradingDay(date: Date): boolean {
    if (this.tradingDays.size === 0) {
      const weekday = new Date(date.getTime() + 8 * 3600_000).getUTCDay();
      return weekday !== 0 && weekday !== 6;
    }
    return this.tradingDays.has(shanghaiDayKey(date));
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      for (const id of [morningRoutineId(this.store),reviewId]) this.reconcileBriefing(id,now);
      const due = this.store.routines.listDue(now.toISOString());
      for (const routine of due) {
        if (this.store.routines.get(routine.id)?.enabled) await this.handleDue(routine, now);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async handleDue(
    routine: RoutineRecord,
    now: Date,
  ): Promise<void> {
    if (this.store.settings.get<BriefingAttempt>('routine.briefing-attempt:'+routine.id)) return;
    const next = computeNextRun(routine.schedule, now);
    const nextIso = next === null ? null : next.toISOString();
    const settings = readProactiveSettings(this.store);
    if (!this.registry.isHired(routine.botId) || !settings.enabled || !settings.autoAnalysis || settings.observeOnly) {
      this.store.routines.setNextRun(routine.id, nextIso);
      return;
    }
    if (routine.tradingDaysOnly && !this.isTradingDay(now)) {
      this.store.routines.setNextRun(routine.id, nextIso);
      return;
    }
    const dueAt = routine.nextRunAt === null ? now.getTime() : Date.parse(routine.nextRunAt);
    if (Number.isFinite(dueAt) && now.getTime() - dueAt > MISSED_GRACE_MS) {
      this.log(`routine ${routine.id} missed its window; skipping this occurrence`);
      this.store.routines.setNextRun(routine.id, nextIso);
      return;
    }

    if (this.isBriefing(routine.id)) {
      if (!await this.awake()) return;
      const current = this.store.routines.get(routine.id);
      if (!current?.enabled || current.nextRunAt !== routine.nextRunAt ||
          this.now().getTime() - dueAt > MISSED_GRACE_MS) return;
      try {
        await this.submitBriefing(current,current.nextRunAt,false);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'bot_busy'))
          this.log(`briefing ${routine.id} could not start; will retry within its window`,error);
      }
      return;
    }

    try {
      await this.orchestrator.submitProactive(routine.botId, {
        title: routine.title,
        label: '主动消息',
        prompt: routine.prompt,
        origin: 'routine',
        meta: { routineId: routine.id, schedule: describeSchedule(routine.schedule) },
      });
      this.store.routines.markRun(routine.id, now.toISOString(), nextIso);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'bot_busy') return;
      this.log(`routine ${routine.id} could not start`, error);
      this.store.routines.setNextRun(routine.id, nextIso);
    }
  }

  private isBriefing(id: string): boolean {
    return id === morningRoutineId(this.store) || id === reviewId;
  }

  private reconcileBriefing(id:string,now:Date): void {
    const key='routine.briefing-attempt:'+id;
    const attempt=this.store.settings.get<BriefingAttempt>(key);
    if (!attempt) return;
    const task=this.store.tasks.get(attempt.taskId);
    if (task?.status === 'running') return;
    const routine=this.store.routines.get(id);
    const generated=task?.status === 'done' && this.store.messages.listByTask(task.id)
      .some(m=>m.role==='bot' && m.kind==='text' && m.content.trim()!=='');
    if (generated && routine) {
      transaction(this.store.db,()=>{
        const completed=task.endedAt ?? now.toISOString();
        const next=attempt.dueAt !== null && routine.nextRunAt === attempt.dueAt
          ? computeNextRun(routine.schedule,now)?.toISOString() ?? null : routine.nextRunAt;
        this.store.routines.markRun(id,completed,next);
        this.store.settings.delete(key);
      });
      return;
    }
    const withinWindow=attempt.dueAt!==null && now.getTime()-Date.parse(attempt.dueAt)<=MISSED_GRACE_MS;
    if (routine?.enabled && routine.nextRunAt===attempt.dueAt && withinWindow &&
        task?.endedAt && now.getTime()-Date.parse(task.endedAt)<BRIEFING_RETRY_MS) return;
    this.store.settings.delete(key);
  }

  private async submitBriefing(routine:RoutineRecord,dueAt:string|null,manual:boolean) {
    const key='routine.briefing-attempt:'+routine.id;
    if(this.store.settings.get<BriefingAttempt>(key))
      throw new RoutineValidationError('本期简报正在生成或等待重试。');
    const taskId=randomUUID();
    this.store.settings.set(key,{taskId,dueAt});
    try {
      return await this.orchestrator.submitProactive(routine.botId,{
        taskId,title:routine.title,label:'主动消息',prompt:routine.prompt,origin:'routine',
        meta:{routineId:routine.id,...(manual?{manual:true}:{schedule:describeSchedule(routine.schedule)})},
      });
    } catch(error) {
      if (!this.store.tasks.get(taskId)) this.store.settings.delete(key);
      throw error;
    }
  }

  list(botId: string): RoutineRecord[] {
    return this.store.routines.listByBot(botId);
  }

  get(id: string): RoutineRecord | undefined {
    return this.store.routines.get(id);
  }

  createForBot(botId: string, input: CreateRoutineInput): RoutineRecord {
    this.requireBot(botId);
    const title = input.title.trim();
    if (title === '' || [...title].length > MAX_TITLE_CHARS) {
      throw new RoutineValidationError(`title must be 1-${MAX_TITLE_CHARS} characters`);
    }
    const prompt = input.prompt.trim();
    if (prompt === '' || prompt.length > MAX_PROMPT_CHARS) {
      throw new RoutineValidationError(`prompt must be 1-${MAX_PROMPT_CHARS} characters`);
    }
    const schedule = parseSchedule(input.schedule);
    const now = this.now();
    const next = computeNextRun(schedule, now);
    return this.store.routines.create({
      id: `user:${randomUUID()}`,
      botId,
      source: 'user',
      title,
      schedule,
      prompt,
      tradingDaysOnly: input.tradingDaysOnly === true,
      enabled: false,
      createdAt: now.toISOString(),
      nextRunAt: next === null ? null : next.toISOString(),
    });
  }

  setEnabled(id: string, enabled: boolean): RoutineRecord | undefined {
    const routine = this.store.routines.get(id);
    if (routine === undefined) return undefined;
    const updated = this.store.routines.setEnabled(id, enabled);
    if (updated !== undefined && enabled && (!routine.enabled || updated.nextRunAt === null)) {
      const next = computeNextRun(updated.schedule, this.now());
      return this.store.routines.setNextRun(id, next === null ? null : next.toISOString());
    }
    return updated;
  }

  editManaged(id: string, patch: Record<string, unknown>): RoutineRecord | undefined {
    const current = this.get(id);
    if (!current) return;
    const title = patch.title === undefined ? current.title : patch.title;
    if (typeof title !== 'string' || !title.trim() || [...title.trim()].length > MAX_TITLE_CHARS) {
      throw new RoutineValidationError(`任务名称须为 1–${MAX_TITLE_CHARS} 字。`);
    }
    const prompt = patch.prompt === undefined ? current.prompt : patch.prompt;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.trim().length > MAX_PROMPT_CHARS) {
      throw new RoutineValidationError(`任务指令须为 1–${MAX_PROMPT_CHARS} 字。`);
    }
    const tradingDaysOnly = patch.tradingDaysOnly === undefined ? current.tradingDaysOnly : patch.tradingDaysOnly;
    if (typeof tradingDaysOnly !== 'boolean') throw new RoutineValidationError('仅交易日必须为开或关。');
    const schedule = patch.schedule === undefined ? current.schedule : parseSchedule(patch.schedule);
    const nextRunAt = JSON.stringify(schedule) === JSON.stringify(current.schedule)
      ? current.nextRunAt : computeNextRun(schedule, this.now())?.toISOString() ?? null;
    return transaction(this.store.db, () => {
      const result = this.store.routines.edit(id, { title: title.trim(), prompt: prompt.trim(), schedule, tradingDaysOnly, nextRunAt });
      if (result?.source === 'manifest') this.store.settings.set(`routine.override:${id}`, 'edited');
      return result;
    });
  }

  deleteManaged(id: string): boolean {
    const routine = this.get(id);
    if (!routine) return false;
    return transaction(this.store.db, () => {
      if (routine.source === 'manifest') this.store.settings.set(`routine.override:${id}`, 'deleted');
      return this.store.routines.delete(id);
    });
  }

  delete(id: string): boolean {
    const routine = this.store.routines.get(id);
    if (routine === undefined || routine.source !== 'user') return false;
    return this.store.routines.delete(id);
  }

  async runNow(id: string): Promise<{ taskId: string; messageId: string }> {
    const routine = this.store.routines.get(id);
    if (routine === undefined) throw new RoutineValidationError(`unknown routine "${id}"`);
    if (this.isBriefing(id)) {
      const now=this.now();
      this.reconcileBriefing(id,now);
      const current=this.get(id)!;
      const due=current.nextRunAt;
      const age=due===null?-1:now.getTime()-Date.parse(due);
      return this.submitBriefing(current,age>=0 && age<=MISSED_GRACE_MS?due:null,true);
    }
    const result = await this.orchestrator.submitProactive(routine.botId, {
      title: routine.title,
      label: '主动消息',
      prompt: routine.prompt,
      origin: 'routine',
      meta: { routineId: routine.id, manual: true },
    });
    const now = this.now();
    const next = computeNextRun(routine.schedule, now);
    this.store.routines.markRun(id, now.toISOString(), next === null ? null : next.toISOString());
    return result;
  }

  private requireBot(botId: string): BotManifest {
    const bot = this.registry.get(botId);
    if (bot === undefined) throw new RoutineValidationError(`unknown bot "${botId}"`);
    return bot;
  }
}
