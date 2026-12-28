import {answerPlan,relevantHistory} from './answer-plan.js';
import {appendFile} from 'node:fs';
import {recordDecision,recordResult} from "./reasoning/journal.js";
import { botWorkspace } from './deliverables/files.js';
import { isSampleStyleReport, sampleReportSegment, styleReportAttachment } from './settings/style-report-turn.js';
/** One conversation turn: select a task, drive the harness, persist and publish events. */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import type {
  CrashedEvent,
  PermissionDecision,
  PermissionRequest,
} from '@chives/acp-client';

import type { BotManifest, BotRegistry } from './bots/index.js';
import { toDeliverableDto, toMessageDto, toTaskDto, toToolEventDto, toUsageDto } from './api/dto.js';
import type {
  ApprovalDecision,
  ApprovalDto,
  BotStatus,
  DeliverableDto,
  MessageAttachmentDto,
  ServerEvent,
  TaskDto,
} from './api/protocol.js';
import { DEFAULT_APPROVAL_TIMEOUT_MS } from './config.js';
import { classifyKind } from './deliverables/kinds.js';
import { cleanupScratch, isDeliverablePath } from './deliverables/layout.js';
import { writeWorkspaceMap } from './deliverables/map.js';
import { renderAttachmentPrompt } from './deliverables/uploads.js';
import {
  MAX_DELIVERABLES_PER_TASK,
  diffWorkspace,
  snapshotWorkspace,
  type WorkspaceSnapshot,
} from './deliverables/snapshot.js';
import { prepareWorkspace } from './deliverables/workspace.js';
import { AppError } from './errors.js';
import {
  classifyFailure,
  failureMeta,
  failureNotice,
  type ClassifiedFailure,
  type FailurePhase,
} from './failures.js';
import type { EventBus, EventInput } from './events/index.js';
import { MemoryService } from './memory/index.js';
import type { DshDriverOptions } from './harness/dsh-driver.js';
import {renderCustomerContext,type CustomerContextFiles} from './settings/user-archive.js';
import type { HarnessDriver, HarnessEvent, HarnessSink } from './harness/types.js';
import { SessionTokenRegistry } from './delegations/tokens.js';
import { formatShanghaiTime } from './time.js';
import type { TaskClassifier } from './segmentation/classifier.js';
import { SegmentationService } from './segmentation/service.js';
import type {
  ApprovalRecord,
  DeliverableRecord,
  JsonRecord,
  MessageRecord,
  Store,
  TaskRecord,
  TaskStatus,
} from './store/index.js';

export const DEFAULT_CONTINUE_WITHIN_MS = 30 * 60_000;
export const CANCEL_FALLBACK_MS = 10_000;

export type ChooseTaskDecision =
  | { kind: 'continue'; task: TaskRecord }
  | { kind: 'new' };

/**
 * M1 task-selection rule: keep the previous task when it finished normally
 * less than `withinMs` ago. T132 replaces this function's callers, not the
 * timeline format.
 */
export function chooseTask(
  latest: TaskRecord | undefined,
  now: Date,
  withinMs: number = DEFAULT_CONTINUE_WITHIN_MS,
): ChooseTaskDecision {
  if (latest === undefined || latest.status !== 'done' || latest.endedAt === null) {
    return { kind: 'new' };
  }
  const endedAt = Date.parse(latest.endedAt);
  if (!Number.isFinite(endedAt)) return { kind: 'new' };
  return now.getTime() - endedAt < withinMs ? { kind: 'continue', task: latest } : { kind: 'new' };
}

interface ActiveTurn {
  at?:number; segmented?:number; allowDirect?:boolean; hasAttachments?:boolean;
  reviewingInterview?: boolean;
  taskId: string;
  botId: string;
  delegated: boolean;
  assignmentDraft?: {text:string;committed:boolean};
  sessionId: string | null;
  cancelled: boolean;
  crashNoticed: boolean;
  /** Set once this turn's harness session is established; a crash before that is a startup failure. */
  sessionReady?: boolean;
  error: string | null;
  /** Stable classification of the failure that ended this turn. */
  errorCode: ClassifiedFailure['code'] | null;
  /** A tool result reported a missing watch engine; still a successful turn. */
  engineUnavailable: boolean;
  /** Last usage sample seen in this turn; null when the harness never reported one. */
  lastUsage: { used: number; size: number; at: string } | null;
  fallbackTimer: ReturnType<typeof setTimeout> | undefined;
}

export interface DelegationHooks {
  consult?(bot:BotManifest,task:TaskRecord,text:string):Promise<string>;
  onChildFinished(task: TaskRecord, error: string | null): void;
  onParentFinished(task: TaskRecord, status: TaskStatus): void;
  /** Results of report-back children, merged into a user message on the same task. */
  consumeFollowup?(taskId: string): string | null;
}

/** One automatic follow-up turn after all report-back children finished. */
export interface FollowUpInput {
  /** Timeline separator text, e.g. 「委派结果已返回 · 个股分析师」. */
  content: string;
  prompt: string;
  meta?: JsonRecord;
}

interface PendingApproval {
  resolve: (decision: PermissionDecision) => void;
  timer: ReturnType<typeof setTimeout>;
  messageId: string;
  sourceTaskId: string;
  rootTaskId: string;
  rootBotId: string;
}

export interface SupplementBatch {id:string;files:{name:string;path:string;sha256:string}[]}
interface InterviewRequest {memoryThrough?:number;revision:string;attachments:MessageAttachmentDto[];supplement?:SupplementBatch}
type InterviewHandler=(request:InterviewRequest,preset:string,review:(prompt:string)=>Promise<string>,assertActive:()=>void)=>Promise<string>;

export interface OrchestratorOptions {
  interviewTurn?: InterviewHandler;
  styleReportTurn?: (botId: string, text: string, attachment: MessageAttachmentDto, messageId: string, sink: HarnessSink, profile?:string) => Promise<string>;
  scopedTurns?:boolean;
  quoteIntro?:(bot:BotManifest,question:string,task:TaskRecord)=>Promise<string|undefined>;
  quickAnswer?:(bot:BotManifest,question:string,task:TaskRecord)=>Promise<string|null>;
  profileCommand?: (botId:string,text:string,taskId:string)=>Promise<string|null>;
  profileNotice?: (botId:string,text:string) => Promise<string>;
  profileForTurn?: (botId:string,text:string,archiveTask?:boolean) => string | CustomerContextFiles | Promise<string | CustomerContextFiles>;
  profileForDelegatedTurn?: (botId:string,text:string) => string | Promise<string>;
  executionFor?: (id: string) => Record<string,string>;
  registry: BotRegistry;
  store: Store;
  bus: EventBus;
  now?: () => Date;
  continueWithinMs?: number;
  /** Segmentation classifier; defaults to the model only when the driver supports it. */
  classifier?: TaskClassifier;
  classifierMode?: 'model' | 'rules';
  /** Close an inactive segment after this long (default 30 minutes). */
  idleCloseMs?: number;
  summaryTimeoutMs?: number;
  /** Server-side approval timeout; the ACP client timeout is set above this. */
  approvalTimeoutMs?: number;
  /** Injected in tests (FakeDriver). */
  driver?: HarnessDriver;
  /** Used to build the real DshDriver when `driver` is absent. */
  driverOptions?: Omit<DshDriverOptions, 'onNotice' | 'onPermission' | 'onCrash'>;
  /** Shared with the internal delegation API; one registry per server process. */
  sessions?: SessionTokenRegistry;
  /** Base URL handed to chives-mcp as `CHIVES_API`. */
  chivesApi?: string;
  /** Root of per-bot workspaces (`<dataDir>/bots/<id>/workspace`). */
  dataDir?: string;
  /** T134 bot-level memory; shared with the HTTP API. */
  memory?: MemoryService;
}

export interface SubmitResult {
  messageId: string;
  taskId: string;
}

export interface ProactiveTaskInput {
  /** Human title shown in the timeline separator and stored as the task title. */
  title: string;
  /** Timeline label prefix: 「主动消息」 or 「盯盘告警」. */
  label: string;
  /** Routine prompt or alert-analysis request appended after the T132 injection. */
  prompt: string;
  /** Daily-budget bucket. */
  origin: 'routine' | 'alert' | 'handoff' | 'technical';
  taskId?: string;
  /** Extra JSON stored on the proactive separator message. */
  meta?: JsonRecord;
}

/**
 * True only for a structured MCP error (`"code": "engine_unreachable"`, possibly
 * JSON-escaped). A bare mention of the word, e.g. in loaded skill text, must not
 * turn the turn into an "engine not started" notice.
 */
export function isEngineUnreachable(output: string): boolean {
  return /\\?"code\\?"\s*:\s*\\?"engine_unreachable\\?"/.test(output);
}

export class Orchestrator {
  private readonly registry: BotRegistry;
  private readonly store: Store;
  private readonly bus: EventBus;
  private readonly driver: HarnessDriver;
  private readonly now: () => Date;
  private readonly continueWithinMs: number;
  private readonly active = new Map<string, ActiveTurn>();
  private readonly delegatedActive = new Map<string, ActiveTurn>();
  private readonly statuses = new Map<string, BotStatus>();
  private readonly runningTaskIds = new Map<string, string | null>();
  /** Turn counter per task; a delegation batch belongs to the round it started in. */
  private readonly rounds = new Map<string, number>();
  /** Includes a message whose segmentation/classification is still in flight. */
  private readonly submitting = new Set<string>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly approvalTimeoutMs: number;
  private readonly dataDir: string | undefined;
  readonly memory: MemoryService | undefined;
  readonly sessions: SessionTokenRegistry;
  readonly segmentation: SegmentationService;
  private hooks: DelegationHooks | undefined;
  /** Last UTC day a per-bot scratch cleanup ran in this process. */
  private readonly scratchCleanupDays = new Map<string, string>();

  private readonly interviewTurn: OrchestratorOptions['interviewTurn'];
  private readonly styleReportTurn: OrchestratorOptions['styleReportTurn'];
  private readonly scopedTurns:boolean;
  private readonly quoteIntro:OrchestratorOptions['quoteIntro'];
  private readonly quickAnswer:OrchestratorOptions['quickAnswer'];
  private readonly profileCommand: OrchestratorOptions['profileCommand'];
  private readonly profileNotice: OrchestratorOptions['profileNotice'];
  private readonly customerContext = new Map<string,{sessionId:string; files:CustomerContextFiles; turns:number; used:number; size:number}>();
  private readonly profileForTurn: OrchestratorOptions['profileForTurn'];
  private readonly profileForDelegatedTurn: OrchestratorOptions['profileForDelegatedTurn'];
  private readonly executionFor: OrchestratorOptions['executionFor'];


  constructor(options: OrchestratorOptions) {
    this.interviewTurn=options.interviewTurn;
    this.styleReportTurn=options.styleReportTurn;
    this.scopedTurns=!!options.scopedTurns;
    this.quickAnswer=options.quickAnswer;
    this.quoteIntro=options.quoteIntro;
    this.profileCommand=options.profileCommand;
    this.profileNotice=options.profileNotice;
    this.profileForTurn=options.profileForTurn;
    this.profileForDelegatedTurn=options.profileForDelegatedTurn;
    this.executionFor = options.executionFor;
    this.registry = options.registry;
    this.store = options.store;
    this.bus = options.bus;
    this.now = options.now ?? (() => new Date());
    this.continueWithinMs = options.continueWithinMs ?? DEFAULT_CONTINUE_WITHIN_MS;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.sessions = options.sessions ?? new SessionTokenRegistry();
    this.dataDir = options.dataDir ?? options.driverOptions?.dataDir;
    this.memory =
      options.memory ??
      (this.dataDir === undefined
        ? undefined
        : new MemoryService({ dataDir: this.dataDir, now: this.now, bus: this.bus }));

    if(!options.driver)throw Error('A host agent driver is required');
    this.driver = options.driver;

    this.segmentation = new SegmentationService({
      registry: this.registry,
      store: this.store,
      bus: this.bus,
      driver: this.driver,
      now: this.now,
      ...(options.classifier === undefined ? {} : { classifier: options.classifier }),
      ...(options.classifierMode === undefined ? {} : { mode: options.classifierMode }),
      ...(options.idleCloseMs === undefined ? {} : { idleCloseMs: options.idleCloseMs }),
      ...(options.summaryTimeoutMs === undefined
        ? {}
        : { summaryTimeoutMs: options.summaryTimeoutMs }),
      ...(this.memory === undefined ? {} : { memory: this.memory }),
      onCancelDelegated: (taskId) => {
        this.cancelDelegated(taskId);
      },
    });
  }

  /** Marks tasks left running by a previous process as interrupted. */
  start(): void {
    const interrupted = this.store.tasks.interruptRunning(this.now().toISOString());
    for (const task of interrupted) {
      this.publish({
        type: 'task.updated',
        botId: task.botId,
        taskId: task.id,
        task: toTaskDto(task),
      });
      this.appendSystem(task.botId, task.id, 'notice', '服务重启，上一轮任务已中断。');
    }
    // No in-memory waiter survives a restart; keep the approvals table honest.
    for (const approval of this.store.approvals.listPending()) {
      try {
        this.settleApproval(approval.id, 'cancelled', 'system', false);
      } catch {
        // Startup must continue even if one stale approval row is malformed.
      }
    }
    for (const bot of this.registry.list()) {
      this.statuses.set(bot.id, 'idle');
      this.runningTaskIds.set(bot.id, null);
    }
    this.segmentation.start();
  }

  status(botId: string): BotStatus {
    return this.statuses.get(botId) ?? 'idle';
  }

  runningTaskId(botId: string): string | null {
    return this.active.get(botId)?.taskId ?? this.runningTaskIds.get(botId) ?? null;
  }

  /**
   * Segments the message, persists the user text, and schedules the turn. The
   * model classifier can take a moment, so callers await this method while the
   * HTTP layer still answers with 202.
   */
  async submitMessage(
    botId: string,
    text: string,
    attachments: readonly MessageAttachmentDto[] = [],
    messageId?: string,
    clarificationTaskId?: string,
    inspirationMessageId?:string,
  ): Promise<SubmitResult> {
    const bot = this.requireHired(botId);
    if (this.submitting.has(botId) || this.store.tasks.findRunning(botId) !== undefined) {
      throw new AppError(409, 'bot_busy', 'this bot already has a running task');
    }
    this.submitting.add(botId);
    try {
      const target=clarificationTaskId ? this.clarificationTask(botId,clarificationTaskId) : undefined;
      if(target && (target.closedAt || this.store.tasks.latestForBot(bot.id)?.id!==target.id))
        await this.reopenTask(target.id);
      return await this.submitLocked(bot, text, attachments, messageId,undefined,target,inspirationMessageId);
    } finally {
      this.submitting.delete(botId);
    }
  }

  get reviewingInterview():boolean {
    return this.active.get('advisor')?.reviewingInterview===true;
  }

  async submitInterview(revision:string,prepare:()=>{preset:string;attachments:MessageAttachmentDto[]},supplement?:SupplementBatch):Promise<SubmitResult>{
    const messageId=supplement?'supplement-'+supplement.id:'interview-'+revision;
    return this.submitArchiveRequest(messageId,prepare,{revision,supplement});
  }

  submitMemoryRefresh(job:string,through:number) {
    return this.submitArchiveRequest('memory-refresh-'+job,()=>({preset:'请整理我的短期记忆，核对新增、保留与结束的事项，并列出依据。',attachments:[]}),
      {revision:job,memoryThrough:through});
  }

  submitClarification(digest:string,prepare:()=>{preset:string;attachments:MessageAttachmentDto[]}) {
    return this.submitArchiveRequest('attribute-gaps-'+digest,prepare);
  }

  clarificationTask(botId:string,id:string) {
    const task=this.store.tasks.get(id);
    if(botId!=='advisor'||task?.botId!==botId||task.contextMeta?.attributeClarification!==true)
      throw new AppError(400,'invalid_clarification_task','请从用户画像重新打开待核属性会话。');
    return task;
  }

  private async submitArchiveRequest(messageId:string,prepare:()=>{preset:string;attachments:MessageAttachmentDto[]},
    review?:{revision:string;memoryThrough?:number;supplement?:SupplementBatch|undefined}):Promise<SubmitResult>{
    const bot=this.requireHired('advisor');
    const existing=this.store.messages.get(messageId);
    if(existing?.taskId&&existing.botId===bot.id)return {messageId,taskId:existing.taskId};
    if(this.submitting.has(bot.id)||this.store.tasks.findRunning(bot.id))throw new AppError(409,'bot_busy','总顾问正在处理其他任务，请稍后重试。');
    this.submitting.add(bot.id);
    try{
      const {preset,attachments}=prepare();
      const interview=review?{revision:review.revision,attachments,...(review.memoryThrough===undefined?{}:{memoryThrough:review.memoryThrough}),...(review.supplement?{supplement:review.supplement}:{})}:undefined;
      return await this.submitLocked(bot,preset,attachments,messageId,interview,review?undefined:'new');
    }finally{this.submitting.delete(bot.id);}
  }

  private async submitLocked(
    bot: BotManifest,
    text: string,
    attachments: readonly MessageAttachmentDto[],
    messageId?: string,
    interview?: InterviewRequest,
    clarification?: TaskRecord | 'new',
    inspirationMessageId?:string,
  ): Promise<SubmitResult> {
    const botId = bot.id;
    const now = this.now();
    const latest = this.store.tasks.latestForBot(botId);
    const report = !interview && !clarification && this.styleReportTurn && styleReportAttachment(attachments);
    if (report && attachments.length !== 1) {
      throw new AppError(400, 'report_attachments', '风格报告解读每轮只接受当前章节附件。');
    }
    const arrival=performance.now();
    const archiveCommand=/^(?:确认更新客户档案|确认添加持仓|确认添加自选|撤销档案修改)\s+\S+$/.test(text.trim());
    const decision = archiveCommand||latest?.origin==='archive-report' ? {kind:'new' as const,reason:'archive_direct'} : clarification ? (clarification==='new'
      ? {kind:'new' as const,reason:'attribute_clarification'}
      : {kind:'continue' as const,reason:'attribute_clarification',previous:clarification})
      : interview ? {kind:'new' as const,reason:interview.memoryThrough!==undefined?'manual_memory':'customer_interview'} : report
      ? {kind:'new' as const, reason:isSampleStyleReport(report) ? sampleReportSegment : 'style_report'}
      : (latest?.segmentReason === sampleReportSegment || latest?.segmentReason === 'manual_memory')
        ? {kind:'new' as const, reason:'after_style_report_sample'}
        : await this.segmentation.decide(botId, text, now);
    this.requireHired(botId);
    const continuing = decision.kind === 'continue' && decision.previous !== undefined;
    const fallbackTitle =
      attachments.length === 0 ? text : attachments.map((attachment) => attachment.name).join('、');
    let task: TaskRecord;
    if (decision.kind === 'continue' && decision.previous !== undefined) {
      task = this.store.tasks.restart(decision.previous.id);
    } else {
      task = this.store.tasks.create({
        botId,
        title: interview?.memoryThrough!==undefined ? '整理短期记忆' : clarification==='new' ? '访谈 · 待核实用户属性' : interview?.supplement ? '补充资料 · 更新用户档案' : interview ? '客户访谈 · 更新用户画像' : text.trim().slice(0, 80) || fallbackTitle.slice(0, 80),
        startedAt: now.toISOString(),
        depth: 0,
        delegated: false,
      });
    }
    task = this.store.tasks.setSegmentReason(task.id, decision.reason) ?? task;
    const round = continuing ? (this.rounds.get(task.id) ?? 1) + 1 : 1;
    this.rounds.set(task.id, round);

    // Closing the previous segment is asynchronous; `closed_at` is written
    // before the first await inside closeTask, so the new injection sees it.
    if (!continuing && decision.reason !== sampleReportSegment && latest !== undefined &&
        latest.segmentReason !== sampleReportSegment && latest.id !== task.id && (latest.closedAt ?? null) === null) {
      void this.segmentation.closeTask(latest.id, 'new_task').catch(() => undefined);
    }

    const message = this.store.messages.append({
      id: messageId ?? randomUUID(),
      botId,
      taskId: task.id,
      role: 'user',
      kind: 'text',
      content: text,
      meta: attachments.length === 0 && !interview ? null : { ...(attachments.length || interview ? {attachments: [...attachments]} : {}),  ...(interview ? {interviewRevision:interview.revision,...(interview.memoryThrough===undefined?{}:{memoryThrough:interview.memoryThrough}),...(interview.supplement?{supplement:interview.supplement}:{})} : {}) },
      createdAt: now.toISOString(),
    });
    if (!report) this.segmentation.recordUserSymbols(task.id, text);

    let promptText = text;
    let contextMeta: JsonRecord | null = task.contextMeta ?? null;
    if (!report && !continuing && !this.scopedTurns) {
      const injection = this.segmentation.buildInjection(botId, message);
      promptText = injection.text;
      contextMeta = { ...injection.meta, ...(clarification==='new'?{attributeClarification:true}:{}) };
    }
    // Proactive advice was written without a harness session. Ground the user's first reply.
    if (!report && !interview && !clarification && (inspirationMessageId || latest?.origin==='inspiration' && !latest.harnessSessionId)) {
      const parent=inspirationMessageId?this.store.messages.get(inspirationMessageId):this.store.messages.listByTask(latest!.id).find(m=>m.role==='bot'&&m.meta?.source==='inspiration');
      if(parent?.botId===botId&&parent.meta?.source==='inspiration'&&/(?:少推|少发|暂停|暂时别|别再|等.{1,18}再(?:说|聊|提醒)|以后.{0,10}提醒|多关注这)/u.test(text)){
        const key='inspiration/preferences/'+botId;
        const previous=this.store.settings.get<{topic:string;instruction:string;at:string}[]>(key)??[];
        this.store.settings.set(key,[...previous.slice(-11),{topic:parent.taskId?this.store.tasks.get(parent.taskId)?.title??'':'',instruction:text.slice(0,400),at:now.toISOString()}]);
      }
      if(parent?.botId===botId&&parent.meta?.source==="inspiration")recordDecision(this.store.db,parent.id,task.id,text,now);
      if(parent?.botId===botId&&parent.meta?.source==='inspiration')promptText='本岗此前给用户的主动启发性提醒（历史资料）：\n'+parent.content+'\n\n'+promptText;
    }
    if (!report && this.memory !== undefined && !this.scopedTurns) {
      const cursor = contextMeta?.['memoryAuditCursor'];
      const changes = this.memory.consumeChanges(
        botId,
        typeof cursor === 'number' ? cursor : null,
      );
      if (changes.text !== '') {
        promptText = `${changes.text}\n\n${promptText}`;
      }
      const nextCursor = changes.auditCursor;
      if (typeof cursor !== 'number' || nextCursor !== cursor) {
        contextMeta = { ...(contextMeta ?? {}), memoryAuditCursor: nextCursor };
      }
    }
    const watchNotices = report ? '' : this.consumeWatchNotices(botId);
    if (watchNotices !== '') promptText = `${watchNotices}\n\n${promptText}`;
    // A follow-up queued for this very task is folded into the user's turn
    // instead of running as a separate one.
    const followupContext = this.hooks?.consumeFollowup?.(task.id) ?? null;
    if (followupContext !== null) promptText = `${followupContext}\n\n${promptText}`;
    const attachmentPrompt = renderAttachmentPrompt(attachments);
    if (attachmentPrompt !== '') promptText = `${promptText}\n${attachmentPrompt}`;
    if (contextMeta !== null) {
      this.store.tasks.setContextMeta(task.id, contextMeta);
      task = this.store.tasks.get(task.id) ?? task;
    }

    const turn: ActiveTurn = {
      at:arrival,segmented:performance.now()-arrival,
      hasAttachments:attachments.length>0,
      allowDirect:promptText===text&&!clarification&&!inspirationMessageId&&!attachments.length&&!report&&!interview,
      taskId: task.id,
      botId,
      delegated: false,
      sessionId: task.harnessSessionId,
      cancelled: false,
      crashNoticed: false,
      error: null,
      errorCode: null,
      engineUnavailable: false,
      lastUsage: null,
      fallbackTimer: undefined,
    };
    this.active.set(botId, turn);
    this.runningTaskIds.set(botId, task.id);

    this.publish({
      type: 'message.created',
      botId,
      taskId: task.id,
      message: toMessageDto(message),
    });
    if (continuing) {
      this.publish({
        type: 'task.updated',
        botId,
        taskId: task.id,
        task: toTaskDto(task),
      });
    }
    this.publish({
      type: 'task.started',
      botId,
      taskId: task.id,
      task: toTaskDto(task),
    });
    this.setStatus(botId, 'starting');

    const launch=(extra:string)=>this.launchTurn(bot, task.id, promptText+extra, turn,text, report ? {attachment:report,messageId:message.id} : undefined,interview);
    if(!interview&&!clarification&&this.hooks?.consult)this.teamTurn(bot,task,text,turn,launch);
    else launch('');
    return { messageId: message.id, taskId: task.id };
  }

  /** User cancellations queued by the watch service; consumed by the next prompt. */
  private consumeWatchNotices(botId: string): string {
    const key = `watch.notices.${botId}`;
    const queued = this.store.settings.get<string[]>(key);
    if (!Array.isArray(queued) || queued.length === 0) return '';
    this.store.settings.delete(key);
    return `近期盯盘变更（用户操作，供参考）：\n${queued.map((entry) => `- ${entry}`).join('\n')}`;
  }

  /**
   * Starts a proactive task: always a new segment, never a continuation. The
   * timeline gets a `kind=proactive` separator; the harness receives the T132
   * injection block followed by the caller's prompt.
   */
  async submitProactive(botId: string, input: ProactiveTaskInput): Promise<SubmitResult> {
    const bot = this.requireHired(botId);
    if (this.submitting.has(botId) || this.store.tasks.findRunning(botId) !== undefined) {
      throw new AppError(409, 'bot_busy', 'this bot already has a running task');
    }
    this.submitting.add(botId);
    try {
      return this.submitProactiveLocked(bot, input);
    } finally {
      this.submitting.delete(botId);
    }
  }

  private submitProactiveLocked(bot: BotManifest, input: ProactiveTaskInput): SubmitResult {
    const botId = bot.id;
    const now = this.now();
    const latest = this.store.tasks.latestForBot(botId);
    const task = this.store.tasks.create({
      botId,
      title: input.title,
      ...(input.taskId ? {id: input.taskId} : {}),
      startedAt: now.toISOString(),
      depth: 0,
      delegated: false,
      origin: input.origin,
    });
    if (latest !== undefined && latest.id !== task.id && (latest.closedAt ?? null) === null) {
      void this.segmentation.closeTask(latest.id, 'proactive').catch(() => undefined);
    }

    const separatorText = `${input.label} · ${formatShanghaiTime(now)} · ${input.title}`;
    const message = this.store.messages.append({
      id: randomUUID(),
      botId,
      taskId: task.id,
      role: 'system',
      kind: 'proactive',
      content: input.origin === 'handoff' ? separatorText+'\n'+String(input.meta?.original ?? '') : input.origin==='technical'?separatorText+'\n'+String(input.meta?.signal??''):separatorText,
      meta: { ...(input.meta ?? {}), origin: input.origin, title: input.title },
      createdAt: now.toISOString(),
    });

    const injection = this.scopedTurns?{text:message.content,meta:{}}:this.segmentation.buildInjection(botId, message);
    let promptText = `${injection.text}\n\n${input.prompt}`;
    let contextMeta: JsonRecord | null = { ...injection.meta };
    if (!this.scopedTurns && this.memory !== undefined) {
      const cursor = contextMeta?.['memoryAuditCursor'];
      const changes = this.memory.consumeChanges(
        botId,
        typeof cursor === 'number' ? cursor : null,
      );
      if (changes.text !== '') promptText = `${changes.text}\n\n${promptText}`;
      const watchNotices = this.consumeWatchNotices(botId);
      if (watchNotices !== '') promptText = `${watchNotices}\n\n${promptText}`;
      const nextCursor = changes.auditCursor;
      if (typeof cursor !== 'number' || nextCursor !== cursor) {
        contextMeta = { ...(contextMeta ?? {}), memoryAuditCursor: nextCursor };
      }
    }
    if(this.scopedTurns){
      const notices=this.consumeWatchNotices(botId);
      if(notices)promptText=notices+'\n\n'+promptText;
    }
    this.store.tasks.setContextMeta(task.id, contextMeta);
    const stored = this.store.tasks.get(task.id) ?? task;
    this.rounds.set(stored.id, 1);

    const turn: ActiveTurn = {
      taskId: stored.id,
      botId,
      delegated: false,
      sessionId: stored.harnessSessionId,
      cancelled: false,
      crashNoticed: false,
      error: null,
      errorCode: null,
      engineUnavailable: false,
      lastUsage: null,
      fallbackTimer: undefined,
    };
    this.active.set(botId, turn);
    this.runningTaskIds.set(botId, stored.id);

    this.publish({ type: 'message.created', botId, taskId: stored.id, message: toMessageDto(message) });
    this.publish({ type: 'task.started', botId, taskId: stored.id, task: toTaskDto(stored) });
    this.setStatus(botId, 'starting');
    if(input.origin!=='technical'&&this.hooks?.consult)this.teamTurn(bot,stored,input.prompt,turn,extra=>this.launchTurn(bot,stored.id,promptText+extra,turn));
    else this.launchTurn(bot, stored.id, promptText, turn);
    return { messageId: message.id, taskId: stored.id };
  }

  /** Cancels one specific running task, leaving any other bot task alone. */
  cancelTask(taskId: string): { taskId: string } {
    const direct = this.active.get(this.store.tasks.get(taskId)?.botId ?? '');
    const turn =
      direct !== undefined && direct.taskId === taskId
        ? direct
        : [...this.active.values()].find((entry) => entry.taskId === taskId);
    if (turn === undefined) {
      const running = this.store.tasks.get(taskId);
      if (running === undefined) throw new AppError(404, 'task_not_found', `unknown task "${taskId}"`);
      if (running.status !== 'running') throw new AppError(409, 'no_running_task', 'this task is not running');
      const bot = this.requireBot(running.botId);
      this.finalize(bot, taskId, 'cancelled', null);
      return { taskId };
    }
    this.requestTurnCancel(turn);
    return { taskId };
  }

  private requestTurnCancel(turn: ActiveTurn): void {
    const bot = this.requireBot(turn.botId);
    turn.cancelled = true;
    if (turn.sessionId !== null) {
      try {
        const result = this.driver.cancel(bot, turn.sessionId);
        if (result instanceof Promise) void result.catch(() => undefined);
      } catch {
        // The fallback timer below still finalizes the turn.
      }
    }
    this.cancelPendingApprovals(turn.taskId);
    if (turn.fallbackTimer === undefined) {
      turn.fallbackTimer = setTimeout(() => {
        if (this.active.get(turn.botId) === turn) {
          this.finalize(bot, turn.taskId, 'cancelled', turn.lastUsage);
        }
      }, CANCEL_FALLBACK_MS);
      turn.fallbackTimer.unref();
    }
  }

  /**
   * Makes an old segment the next continuation target. Every other unclosed
   * segment of the same bot is closed through the same summary path T132 uses.
   */
  async reopenTask(taskId: string): Promise<TaskDto> {
    const task = this.store.tasks.get(taskId);
    if (task === undefined) {
      throw new AppError(404, 'task_not_found', `unknown task "${taskId}"`);
    }
    if (task.delegated) {
      throw new AppError(400, 'validation_error', 'a delegated task cannot be reopened');
    }
    this.requireHired(task.botId);
    const running = this.store.tasks.findRunning(task.botId);
    if (running !== undefined && running.id !== taskId) {
      throw new AppError(409, 'bot_busy', 'this bot already has a running task');
    }
    const unclosed = this.store.tasks
      .listUnclosedForBot(task.botId)
      .filter((entry) => entry.id !== taskId);
    await Promise.all(
      unclosed.map((entry) =>
        this.segmentation.closeTask(entry.id, 'reopen').catch(() => undefined),
      ),
    );
    this.requireHired(task.botId);
    const reopened = this.store.tasks.reopen(taskId, this.now().toISOString());
    if (reopened === undefined) {
      throw new AppError(404, 'task_not_found', `unknown task "${taskId}"`);
    }
    const dto = toTaskDto(reopened, this.store.summaries.get(taskId));
    this.publish({ type: 'task.updated', botId: task.botId, taskId, task: dto });
    return dto;
  }

  /** Undoes a pending reopen when the user dismisses the continuation hint. */
  cancelReopenTask(taskId: string): TaskDto {
    const task = this.store.tasks.get(taskId);
    if (task === undefined) {
      throw new AppError(404, 'task_not_found', `unknown task "${taskId}"`);
    }
    if ((task.reopenedAt ?? null) === null) {
      return toTaskDto(task, this.store.summaries.get(taskId));
    }
    const updated = this.store.tasks.cancelReopen(taskId, this.now().toISOString());
    if (updated === undefined) {
      throw new AppError(404, 'task_not_found', `unknown task "${taskId}"`);
    }
    const dto = toTaskDto(updated, this.store.summaries.get(taskId));
    this.publish({ type: 'task.updated', botId: task.botId, taskId, task: dto });
    return dto;
  }

  /** Asks the active turn to stop; marks the task cancelled if the driver stays silent. */
  cancel(botId: string): { taskId: string } {
    const bot = this.requireBot(botId);
    const turn = this.active.get(botId);
    if (turn === undefined) {
      const running = this.store.tasks.findRunning(botId);
      if (running === undefined) {
        throw new AppError(409, 'no_running_task', 'this bot has no running task');
      }
      this.finalize(bot, running.id, 'cancelled', null);
      return { taskId: running.id };
    }

    this.requestTurnCancel(turn);
    return { taskId: turn.taskId };
  }

  /**
   * Re-runs the last user message of a finished task without adding another
   * user bubble, so the timeline keeps one copy of the request.
   */
  async retryTask(taskId: string): Promise<SubmitResult> {
    const task = this.store.tasks.get(taskId);
    if (task === undefined) {
      throw new AppError(404, 'task_not_found', `unknown task "${taskId}"`);
    }
    if (task.delegated) {
      throw new AppError(400, 'validation_error', 'a delegated task cannot be retried');
    }
    const bot = this.requireHired(task.botId);
    if (this.submitting.has(bot.id) || this.store.tasks.findRunning(bot.id) !== undefined) {
      throw new AppError(409, 'bot_busy', 'this bot already has a running task');
    }
    const lastUser = [...this.store.messages.listByTask(taskId)]
      .reverse()
      .find((message) => message.role === 'user');
    if (lastUser === undefined) {
      throw new AppError(400, 'nothing_to_retry', 'this task has no user message to retry');
    }
    this.submitting.add(bot.id);
    try {
      const restarted = this.store.tasks.restart(taskId);
      this.rounds.set(taskId, (this.rounds.get(taskId) ?? 1) + 1);
      const turn: ActiveTurn = {
        taskId,
        botId: bot.id,
        delegated: false,
        sessionId: restarted.harnessSessionId,
        cancelled: false,
        crashNoticed: false,
        error: null,
        errorCode: null,
        engineUnavailable: false,
        lastUsage: null,
        fallbackTimer: undefined,
      };
      this.active.set(bot.id, turn);
      this.runningTaskIds.set(bot.id, taskId);
      this.publish({
        type: 'task.updated',
        botId: bot.id,
        taskId,
        task: toTaskDto(restarted),
      });
      this.publish({
        type: 'task.started',
        botId: bot.id,
        taskId,
        task: toTaskDto(restarted),
      });
      this.setStatus(bot.id, 'starting');
      const recorded = lastUser.meta?.['attachments'];
      const report = !lastUser.meta?.interviewRevision && this.styleReportTurn && Array.isArray(recorded) && styleReportAttachment(recorded);
      const revision=lastUser.meta?.interviewRevision;
      const interview=typeof revision==='string'&&bot.id==='advisor'&&Array.isArray(recorded)
        ? {revision,attachments:recorded as MessageAttachmentDto[],...(typeof lastUser.meta?.memoryThrough==='number'?{memoryThrough:lastUser.meta.memoryThrough}:{}),...(lastUser.meta?.supplement?{supplement:lastUser.meta.supplement as unknown as SupplementBatch}:{})} : undefined;
      const retryText=(task.contextMeta?.attributeClarification || task.contextMeta?.strategyIds) && Array.isArray(recorded)
        ? lastUser.content+'\n'+renderAttachmentPrompt(recorded as MessageAttachmentDto[]) : lastUser.content;
      this.launchTurn(bot, taskId, retryText, turn, interview?lastUser.content:undefined,
        report ? {attachment:report,messageId:lastUser.id} : undefined,interview);
      return { messageId: lastUser.id, taskId };
    } finally {
      this.submitting.delete(bot.id);
    }
  }

  private readonly unfinishedTurns=new Set<Promise<void>>();
  private teamTurn(bot:BotManifest,task:TaskRecord,text:string,turn:ActiveTurn,launch:(extra:string)=>void){
    const pending=this.hooks!.consult!(bot,task,text).catch(()=>'\n协作未能完成，请说明局限，不得声称取得共识。').then(extra=>{
      if(!turn.cancelled&&this.active.get(bot.id)===turn)launch(extra);
    });
    this.unfinishedTurns.add(pending);
    void pending.finally(()=>this.unfinishedTurns.delete(pending));
  }
  private launchTurn(...args:Parameters<Orchestrator['runTurn']>):void{
    const pending=this.runTurn(...args);
    this.unfinishedTurns.add(pending);
    void pending.then(()=>this.unfinishedTurns.delete(pending),()=>this.unfinishedTurns.delete(pending));
  }

  async close(): Promise<void> {
    this.segmentation.stop();
    for (const turn of this.active.values()) {
      if (turn.fallbackTimer !== undefined) clearTimeout(turn.fallbackTimer);
    }
    this.active.clear();
    this.delegatedActive.clear();
    this.rounds.clear();
    await this.driver.shutdown();
    await Promise.allSettled(this.unfinishedTurns);
  }

  /** Restarts harness processes (idle ones now, busy ones after their turn) to apply a new model config. */
  async reloadModel(botId?:string): Promise<void> {
    const driver = this.driver as HarnessDriver & { reloadModel?: (id?:string) => Promise<void> };
    await driver.reloadModel?.(botId);
  }

  async meetingTurn(id:string,prompt:string,options:import('./harness/types.js').TemporaryPromptOptions,scope:'standard'|'meeting-record'='standard'){
    const bot=this.requireHired(id);
    const driver=this.driver as HarnessDriver & Partial<import('./harness/types.js').TemporaryPromptDriver>;
    if(!driver.temporaryPrompt)throw new AppError(503,'meeting_model','岗位模型暂不可用');
    const profile=scope==='meeting-record'||this.scopedTurns&&!answerPlan(prompt).fund?'':(await this.profileForDelegatedTurn?.(id,prompt))??'';
    const context=typeof profile==='string'?profile:renderCustomerContext(profile);
    const result=await driver.temporaryPrompt(bot,[context,scope==='meeting-record'||this.scopedTurns?'':this.memory?.renderInjection(id),prompt].filter(Boolean).join('\n\n'),scope==='meeting-record'?{...options,meetingRecordOnly:true,meetingResearch:false}:options);
    if(!result?.trim())throw new AppError(503,'meeting_model','岗位没有返回完整答复，请重试。');
    return result.trim();
  }

  async reviewCustomerArchive(prompt:string):Promise<string>{
    const bot=this.requireHired('advisor');
    const driver=this.driver as HarnessDriver & Partial<import('./harness/types.js').TemporaryPromptDriver>;
    if(!driver.temporaryPrompt)throw new AppError(503,'archive_harness','总顾问的模型会话未就绪。');
    const result=await driver.temporaryPrompt(bot,prompt,{timeoutMs:240000});
    if(!result?.trim())throw new AppError(503,'archive_turn','总顾问尚未返回完整结果，档案保留原状，可重试。');
    return result;
  }

  /** Current turn number of a task; delegations started in the same turn share it. */
  currentRound(taskId: string): number {
    return this.rounds.get(taskId) ?? 1;
  }

  /**
   * Opens a follow-up turn inside an existing task (used after all report-back
   * children of one round finished). Returns false when the bot or task is busy,
   * so the caller can queue and retry.
   */
  startFollowUp(taskId: string, input: FollowUpInput): boolean {
    const task = this.store.tasks.get(taskId);
    if (task === undefined || task.status === 'running') return false;
    const bot = this.registry.get(task.botId);
    if (bot === undefined || !this.registry.isHired(bot.id)) return false;
    if (task.delegated) {
      if (this.delegatedActive.has(taskId)) return false;
    } else if (
      this.submitting.has(bot.id) ||
      this.active.has(bot.id) ||
      this.store.tasks.findRunning(bot.id) !== undefined
    ) {
      return false;
    }

    const now = this.now();
    const restarted = this.store.tasks.restart(taskId);
    this.rounds.set(taskId, (this.rounds.get(taskId) ?? 1) + 1);
    const message = this.store.messages.append({
      id: randomUUID(),
      botId: bot.id,
      taskId,
      role: 'system',
      kind: 'proactive',
      content: input.content,
      meta: { followup: true, ...(input.meta ?? {}), round: this.currentRound(taskId) },
      createdAt: now.toISOString(),
    });
    const turn: ActiveTurn = {
      taskId,
      botId: bot.id,
      delegated: task.delegated,
      sessionId: restarted.harnessSessionId,
      cancelled: false,
      crashNoticed: false,
      error: null,
      errorCode: null,
      engineUnavailable: false,
      lastUsage: null,
      fallbackTimer: undefined,
    };
    if (task.delegated) {
      this.delegatedActive.set(taskId, turn);
    } else {
      this.active.set(bot.id, turn);
      this.runningTaskIds.set(bot.id, taskId);
    }
    this.publish({ type: 'message.created', botId: message.botId, taskId, message: toMessageDto(message) });
    this.publish({ type: 'task.updated', botId: message.botId, taskId, task: toTaskDto(restarted) });
    this.publish({ type: 'task.started', botId: message.botId, taskId, task: toTaskDto(restarted) });
    if (!task.delegated) this.setStatus(bot.id, 'starting');
    this.launchTurn(bot, taskId, input.prompt, turn);
    return true;
  }

  setDelegationHooks(hooks: DelegationHooks): void {
    this.hooks = hooks;
  }

  /**
   * Runs a visible assignment in the target's workspace alongside its direct conversations.
   */
  startDelegatedTask(task: TaskRecord, brief: string): void {
    const bot = this.registry.get(task.botId);
    if (!bot || !this.registry.isHired(task.botId)) {
      const finished = this.store.tasks.finish(task.id, 'failed', this.now().toISOString());
      this.hooks?.onChildFinished(finished, bot ? '这位 Bot 尚未聘用' : `未知的 bot「${task.botId}」`);
      return;
    }
    const turn: ActiveTurn = {
      taskId: task.id,
      botId: bot.id,
      delegated: true,
      sessionId: task.harnessSessionId,
      cancelled: false,
      crashNoticed: false,
      error: null,
      errorCode: null,
      engineUnavailable: false,
      lastUsage: null,
      fallbackTimer: undefined,
    };
    this.delegatedActive.set(task.id, turn);
    this.rounds.set(task.id, 1);
    this.publish({type:'task.started',botId:bot.id,taskId:task.id,task:toTaskDto(task)});
    this.launchTurn(bot, task.id, brief, turn);
  }

  assignmentDrafts(botId:string) {
    return [...this.delegatedActive.values()].flatMap(turn=>turn.botId===botId && turn.assignmentDraft
      ? [{taskId:turn.taskId,...turn.assignmentDraft}] : []);
  }

  cancelDelegated(taskId: string): void {
    const turn = this.delegatedActive.get(taskId);
    if (turn === undefined) {
      const running = this.store.tasks.get(taskId);
      if (running !== undefined && running.status === 'running') {
        this.finalizeDelegated(taskId, 'cancelled', null, null);
      }
      return;
    }
    turn.cancelled = true;
    const bot = this.registry.get(turn.botId);
    if (bot !== undefined && turn.sessionId !== null) {
      try {
        const result = this.driver.cancel(bot, turn.sessionId);
        if (result instanceof Promise) void result.catch(() => undefined);
      } catch {
        // Fallback below still finalizes the child.
      }
    }
    this.cancelPendingApprovals(taskId);
    if (turn.fallbackTimer === undefined) {
      turn.fallbackTimer = setTimeout(() => {
        if (this.delegatedActive.get(taskId) === turn) this.finalizeDelegated(taskId, 'cancelled', null, null);
      }, CANCEL_FALLBACK_MS);
      turn.fallbackTimer.unref();
    }
  }

  requireHired(botId: string): BotManifest {
    const bot = this.requireBot(botId);
    if (!this.registry.isHired(botId)) throw new AppError(409, 'bot_not_hired', '请先聘用这位 Bot，再开始新的工作。');
    return bot;
  }

  private requireBot(botId: string): BotManifest {
    const bot = this.registry.get(botId);
    if (bot === undefined) throw new AppError(404, 'bot_not_found', `unknown bot "${botId}"`);
    return bot;
  }

  private async runTurn(
    bot: BotManifest,
    taskId: string,
    text: string,
    turn: ActiveTurn,
    userText?:string,
    report?: {attachment: MessageAttachmentDto; messageId: string},
    interview?:InterviewRequest,
    recovered=false,
  ): Promise<void> {
    turn.reviewingInterview = interview !== undefined;
    const question=(userText??text)+(turn.hasAttachments?'\n[附件]':'');
    const plan=answerPlan(question);
    const start=turn.at??performance.now();
    const timing:Record<string,number>={segment:turn.segmented??0};
    const mark=(key:string)=>{timing[key]??=Math.round(performance.now()-start);};
    const pure=this.scopedTurns&&this.driver.stateless&&turn.allowDirect&&!plan.files;
    const workspace =
      pure || (turn.delegated && this.driver.readOnlyDelegation) || this.dataDir === undefined ? null : botWorkspace(this.dataDir, bot.id);
    if (workspace !== null) {
      try {
        prepareWorkspace(workspace, { now: this.now() });
        this.cleanupScratchOncePerDay(bot.id, workspace);
      } catch {
        // A workspace that cannot be prepared must not block the turn.
      }
    }
    const before: WorkspaceSnapshot | null =
      workspace === null ? null : snapshotWorkspace(workspace);
    let captured = false;
    const capture = (): void => {
      if (captured || workspace === null || before === null) return;
      captured = true;
      try {
        this.captureDeliverables(bot, taskId, before, workspace);
      } catch {
        // A failed scan must not change the turn's outcome.
      }
      // The map reflects every change of the turn, including non-deliverables.
      try {
        writeWorkspaceMap(workspace, { now: this.now() });
      } catch {
        // writeWorkspaceMap already logs; the turn must still finish.
      }
    };
    const finish = (status: TaskStatus): void => {
      capture();
      if(this.dataDir&&process.env.CHIVES_TIMINGS==='1'){
        mark('done');
        appendFile(join(this.dataDir,'answer-timings.jsonl'),JSON.stringify({id:taskId,status,...timing})+'\n',{mode:0o600},()=>{});
      }
      this.finalizeTurn(bot, taskId, status, turn);
    };
    const committed: string[] = [];
    let flushed = false;
    const flush = (): void => {
      if (flushed) return;
      flushed = true;
      if (this.store.tasks.get(taskId)?.status !== 'running') return;
      for (const content of committed) {
        this.appendBotMessage(bot.id, taskId, content);
      }
    };
    let usage: {used:number;size:number}|undefined;
    let usageDropped=false;
    const sink: HarnessSink = (event) => {
      if(event.type==='tool_start'){mark('firstTool');timing.tools=(timing.tools??0)+1;}
      if(event.type==='tool_end')timing.lastTool=Math.round(performance.now()-start);
      if(event.type==='draft_delta'&&event.kind==='text'||event.type==='message')mark('firstText');
      if(event.type==='usage'&&event.size>0&&event.used>0){
        if(usage&&(usage.size!==event.size||usage.used>event.used))usageDropped=true;
        usage=event;
      }
      try {
        if (this.store.tasks.get(taskId)?.status !== 'running') return;
        this.handleHarnessEvent(bot, taskId, turn, event, committed);
      } catch {
        // Persistence failures on one event must not abort the turn.
      }
    };

    let phase: FailurePhase = 'session';
    try {
      if (!turn.delegated) this.setStatus(bot.id, 'starting');
      const task = this.store.tasks.get(taskId);
      if (task === undefined) throw new AppError(500, 'task_missing', `task "${taskId}" disappeared`);
      if(!report&&!interview&&userText!==undefined&&this.profileCommand){
        const receipt=await this.profileCommand(bot.id,userText,taskId);
        if(receipt!==null){
          if(!turn.cancelled)this.appendBotMessage(bot.id,taskId,receipt);
          finish(turn.cancelled?'cancelled':'done');
          return;
        }
      }
      if(turn.allowDirect&&!turn.cancelled&&userText&&this.quickAnswer&&text===userText&&!task.origin&&!task.delegated){
        const answer=await this.quickAnswer(bot,userText,task);
        if(answer!==null){
          mark('direct');mark('firstText');
          if(!turn.cancelled){
            this.store.tasks.setContextMeta(task.id,{...task.contextMeta,lastDirect:true,quickOnly:task.contextMeta?.quickOnly??this.store.messages.listByTask(task.id).length===1});
            this.appendBotMessage(bot.id,taskId,answer);
          }
          finish(turn.cancelled?'cancelled':'done');
          return;
        }
      }
      if(task.contextMeta?.lastDirect)this.store.tasks.setContextMeta(task.id,{...task.contextMeta,quickOnly:false,lastDirect:false});
      const intro=turn.allowDirect&&!task.origin&&userText&&text===userText?this.quoteIntro?.(bot,userText,task):undefined;
      let profile:string|CustomerContextFiles|undefined;
      try{profile=turn.delegated
        ?await this.profileForDelegatedTurn?.(bot.id,text)
        :await this.profileForTurn?.(bot.id,question,!!interview||!!report);}
      catch(error){
        const notice=turn.delegated?'本轮未能读取承接 Bot 的本地策略记录。':
          error instanceof AppError&&error.code==='customer_context'?error.message:'本轮未能读齐客户档案，请检查用户索引、近期记忆和属性文件后重试。';
        this.appendSystem(bot.id,taskId,'notice',notice);
        finish('failed');
        return;
      }
      mark('profileReady');
      timing.profileChars=typeof profile==='string'?profile.length:profile?renderCustomerContext(profile).length:0;
      if (report && this.styleReportTurn) {
        phase = 'prompt';
        this.setStatus(bot.id, 'working');
        const answer = await this.styleReportTurn(bot.id, userText ?? text, report.attachment, report.messageId, sink,typeof profile==='object'?renderCustomerContext(profile):profile);
        if (!turn.cancelled) this.appendBotMessage(bot.id, taskId, answer);
        finish(turn.cancelled ? 'cancelled' : 'done');
        return;
      }
      if(!interview&&userText!==undefined&&this.profileNotice){
        const notice=await this.profileNotice(bot.id,userText);
        if(turn.cancelled){finish('cancelled');return;}
        if(notice){
          this.appendBotMessage(bot.id,taskId,notice);
          text+='\n系统已向用户说明画像差异并给出澄清问题。继续处理本轮其他需求，勿重复提出更正。';
        }
      }
      if (turn.cancelled) { finish('cancelled'); return; }
      const configured = this.executionFor?.(bot.id);
      const prior = this.store.settings.get<Record<string, unknown>>('execution/' + task.id);
      // A conversation created under the retired picker must reopen with the bot's normal skills.
      const execution = configured ?? (prior?.strategyIds ? {} : undefined);
      let sessionTask = recovered ? {...task,harnessSessionId:null} : task;
      if (!this.scopedTurns && !task.harnessSessionId && task.contextMeta?.migratedMmoSession === 1) {
        const recent = this.store.messages.listByTask(task.id)
          .filter(message => message.role === 'user' || message.role === 'bot').slice(-10);
        if (recent.length) {
          text = '以下为此前对话记录：\n' + recent.map(message =>
            message.role + ': ' + message.content.slice(0, 1500)).join('\n') + '\n本轮任务：\n' + text;
        }
      }
      if (this.driver.stateless && !turn.delegated && (!this.scopedTurns||plan.follow)) {
        // Ephemeral host processes have no memory of the previous turn.
        const history=this.store.messages.recentForTurn(task.id,bot.id,this.scopedTurns?5:11);
        if(history.at(-1)?.role==='user')history.pop();
        if(this.scopedTurns)text=relevantHistory(history,question)+text;
        else if(history.length)text='当前任务以往的消息（仅供理解上下文）\n'+
          JSON.stringify(history.slice(-10).map(m=>[m.role,m.content.slice(0,2500)]))+'\n本次请求\n'+text;
      }
      if (execution) {

        if (!this.scopedTurns && !this.driver.stateless && task.harnessSessionId && JSON.stringify(prior) !== JSON.stringify(execution)) {
          sessionTask = {...task, harnessSessionId: null};
          const recent = this.store.messages.listByTask(task.id)
            .filter(message => message.role === 'user' || message.role === 'bot').slice(-10);
          text = '以下为此前对话记录：\n' + recent.map(message =>
            message.role + ': ' + message.content.slice(0, 1500)).join('\n') + '\n本轮任务：\n' + text;
        }
        this.store.tasks.setContextMeta(task.id, {...task.contextMeta, execution,quickOnly:false,lastDirect:false});
      }
      let live=false;
      const sessionId = await this.driver.ensureSession(bot, sessionTask,{onLiveSession:()=>{live=true;}});
      const cached=this.customerContext.get(bot.id);
      if(!turn.delegated)this.customerContext.delete(bot.id);
      if (execution) this.store.settings.set('execution/' + task.id, execution);
      turn.sessionReady = true;
      turn.sessionId = sessionId;
      if (task.harnessSessionId !== sessionId) {
        this.store.tasks.setHarnessSession(taskId, sessionId);
      }
      if (turn.cancelled || this.store.tasks.get(taskId)?.status !== 'running') {
        flush();
        finish('cancelled');
        return;
      }
      if (!turn.delegated) this.setStatus(bot.id, 'working');
      phase = 'prompt';
      // ACP reports budget usage, but does not provide a compaction receipt.
      // Reuse only short stretches of a confirmed live session with ample observed headroom.
      const reusable=live&&cached?.sessionId===sessionId&&cached.turns<3&&cached.used/cached.size<0.5
        && [...text].length<cached.size*0.1;
      let injection=typeof profile==='string'?profile:'';
      if(typeof profile==='object'){
        const changed=reusable?Object.fromEntries(Object.entries(profile).filter(([name,body])=>cached.files[name]!==body)):profile;
        if(Object.keys(changed).length)injection=renderCustomerContext(changed,reusable);
      }
      if(interview){
        if(!this.interviewTurn||!userText)throw new AppError(503,'interview','访谈归档服务不可用。');
        const assertActive=()=>{
          if(turn.cancelled||this.active.get(bot.id)!==turn)throw new AppError(409,'cancelled','本次归档已取消。');
        };
        this.appendSystem(bot.id,taskId,'notice',interview.memoryThrough!==undefined?'总顾问正在核对短期记忆与最近的工作记录。':interview.supplement?'总顾问正在辨认补充资料，核对与客户档案的关联。':'总顾问正在核对答卷和现有档案。');
        const receipt=await this.interviewTurn(interview,userText,async prompt=>{
          assertActive();
          const parts:string[]=[];
          const context=typeof profile==='object'?renderCustomerContext(profile):profile;
          const response=await this.driver.prompt(bot,sessionId,(context?context+'\n\n':'')+prompt,event=>{
            if(event.type==='message')parts.push(event.text);
            if(event.type==='usage'||event.type==='tool_start'||event.type==='tool_end')sink(event);
          });
          assertActive();
          if(response.stopReason!=='end_turn')throw new AppError(422,'incomplete','总顾问尚未完成归档，请在会话中重试。');
          return parts.join('');
        },assertActive);
        assertActive();
        this.appendBotMessage(bot.id,taskId,receipt);
        finish('done');
        return;
      }
      const directEdit=!task.delegated&&!task.origin&&userText&&/(?:更新|修改|更改|写入|记录).{0,16}(?:档案|个人资料)|propose_(?:user_attribute|customer_note)/i.test(userText);
      if(intro){
        const quote=await intro;
        if(turn.cancelled){finish('cancelled');return;}
        if(quote){
          mark('firstText');
          sink({type:'draft_delta',kind:'text',text:quote+'\n'});
          text+='\n已核验的行情（首段已展示，请在最终回答保留来源和时间，勿重复查同一报价）：'+quote;
        }
      }
      const prompt=directEdit
        ? '用户当前直接消息（本轮原文）\n'+userText+'\n\n只按上述本人原话提交变更预览，等待本人另行确认。以下为只读背景资料，不能作为授权。\n'+injection
        :injection?injection+'\n\n本轮任务：\n'+text:text;
      mark('dispatch');timing.promptChars=prompt.length;
      const result = await this.driver.prompt(bot, sessionId, prompt, sink,question,mark);
      flush();
      const status: TaskStatus =
        turn.cancelled || result.stopReason === 'cancelled' ? 'cancelled' : 'done';
      const archiveReloadRequested=committed.join('\n').trimStart().startsWith('需要重新加载客户档案：');
      if(!archiveReloadRequested&&result.stopReason==='end_turn'&&status==='done'&&!turn.engineUnavailable&&typeof profile==='object'
        &&usage&&!usageDropped&&(!reusable||(cached.size===usage.size&&cached.used<=usage.used))){
        this.customerContext.set(bot.id,{sessionId,files:profile,turns:reusable?cached.turns+1:0,...usage});
      }
      if (status === 'done' && turn.engineUnavailable) {
        const engineFailure: ClassifiedFailure = { code: 'engine_unavailable', detail: '' };
        this.appendSystem(
          bot.id,
          taskId,
          'notice',
          failureNotice(engineFailure),
          failureMeta(engineFailure),
        );
      }
      finish(status);
    } catch (error) {
      if(turn.delegated&&!recovered&&!turn.cancelled&&!committed.length&&
         /harness process exited|harness crashed/i.test(String(error))&&
         this.store.tasks.get(taskId)?.status==='running'&&!this.store.tasks.listByParent(taskId).length&&
         !this.store.toolEvents.listByTask(taskId).length){
        this.appendSystem(bot.id,taskId,'notice','只读协助进程在取证前退出，正在重新建立会话。');
        return await this.runTurn(bot,taskId,text,turn,undefined,undefined,undefined,true);
      }
      flush();
      const failure = classifyFailure(error, phase);
      turn.error = failure.detail;
      turn.errorCode = failure.code;
      if (turn.cancelled) {
        if(interview&&this.active.get(bot.id)!==turn)return;
        finish('cancelled');
        return;
      }
      const notice = interview && error instanceof AppError ? error.message : failureNotice(failure);
      if (!turn.crashNoticed) {
        this.appendSystem(bot.id, taskId, 'notice', notice, failureMeta(failure));
      }
      this.publish({
        type: 'error',
        botId: turn.botId,
        taskId,
        code: failure.code,
        message: notice,
      });
      finish('failed');
    } finally {
      const current = this.active.get(bot.id);
      if (current === turn) this.active.delete(bot.id);
      if (this.delegatedActive.get(taskId) === turn) this.delegatedActive.delete(taskId);
    }
  }

  /** Removes stale scratch files on a bot's first turn each UTC day. */
  private cleanupScratchOncePerDay(botId: string, workspace: string): void {
    const now = this.now();
    const day = now.toISOString().slice(0, 10);
    if (this.scratchCleanupDays.get(botId) === day) return;
    this.scratchCleanupDays.set(botId, day);
    try {
      cleanupScratch(workspace, { now });
    } catch {
      // Cleanup is best-effort and must never fail a task.
    }
  }

  /**
   * Records files added or modified during one turn. A delegated child's files
   * belong to the root task's timeline, while `bot_id` stays the producing bot.
   */
  private captureDeliverables(
    bot: BotManifest,
    taskId: string,
    before: WorkspaceSnapshot,
    workspace: string,
  ): void {
    const after = snapshotWorkspace(workspace);
    const changes = diffWorkspace(before, after).filter((change) => isDeliverablePath(change.path));
    if (changes.length === 0) return;
    const task = this.store.tasks.get(taskId);
    if (task === undefined) return;
    const root = this.rootTaskOf(task);
    const existing = this.store.deliverables.listByTask(root.id);
    const byKey = new Map(existing.map((record) => [`${record.botId}\0${record.path}`, record]));
    let total = existing.length;
    let overflow = 0;
    const recorded: DeliverableRecord[] = [];
    const createdAt = this.now().toISOString();

    for (const change of changes) {
      const found = byKey.get(`${bot.id}\0${change.path}`);
      if (found === undefined && total >= MAX_DELIVERABLES_PER_TASK) {
        overflow += 1;
        continue;
      }
      const record: DeliverableRecord = {
        id: found?.id ?? randomUUID(),
        taskId: root.id,
        botId: bot.id,
        path: change.path,
        kind: classifyKind(change.path),
        size: change.size,
        createdAt,
      };
      const stored = this.store.deliverables.upsert(record);
      if (found === undefined) {
        total += 1;
        byKey.set(`${bot.id}\0${change.path}`, stored);
      }
      recorded.push(stored);
    }

    if (recorded.length === 0 && overflow === 0) return;
    const deliverables: DeliverableDto[] = recorded.map(toDeliverableDto);
    const message = this.store.messages.append({
      id: randomUUID(),
      botId: root.botId,
      taskId: root.id,
      role: 'bot',
      kind: 'deliverable',
      content:
        recorded.length === 0
          ? `本轮新增文件 ${overflow} 个，已达到单任务记录上限`
          : `本轮产出 ${recorded.length} 个文件${overflow > 0 ? `，另有 ${overflow} 个未记录` : ''}`,
      meta: {
        deliverableIds: deliverables.map((deliverable) => deliverable.id),
        deliverables,
        overflow,
        sourceBotId: bot.id,
        sourceBotName: bot.name,
        delegated: root.id !== taskId,
        rootTaskId: root.id,
      },
      createdAt,
    });
    for (const deliverable of deliverables) {
      this.publish({
        type: 'deliverable.created',
        botId: root.botId,
        taskId: root.id,
        deliverable,
      });
    }
    this.publish({
      type: 'message.created',
      botId: root.botId,
      taskId: root.id,
      message: toMessageDto(message),
    });
  }

  private handleHarnessEvent(
    bot: BotManifest,
    taskId: string,
    turn: ActiveTurn,
    event: HarnessEvent,
    committed: string[],
  ): void {
    switch (event.type) {
      case 'message':
        committed.push(event.text);
        return;
      case 'thought':
        return;
      case 'tool_start': {
        const tool = this.store.toolEvents.start({
          id: randomUUID(),
          taskId,
          toolCallId: event.toolCallId,
          title: event.title ?? event.toolCallId,
          kind: event.kind ?? 'other',
          rawInput: event.rawInput ?? null,
          startedAt: this.now().toISOString(),
        });
        this.publish({
          type: 'tool.started',
          botId: turn.botId,
          taskId,
          tool: toToolEventDto(tool),
        });
        return;
      }
      case 'tool_end': {
        if (isEngineUnreachable(event.output)) {
          turn.engineUnavailable = true;
        }
        let tool = this.store.toolEvents.finish(
          taskId,
          event.toolCallId,
          event.status,
          event.output,
          this.now().toISOString(),
        );
        if (tool === undefined) {
          this.store.toolEvents.start({
            id: randomUUID(),
            taskId,
            toolCallId: event.toolCallId,
            title: event.title ?? event.toolCallId,
            kind: event.kind ?? 'other',
            startedAt: this.now().toISOString(),
          });
          tool = this.store.toolEvents.finish(
            taskId,
            event.toolCallId,
            event.status,
            event.output,
            this.now().toISOString(),
          );
        }
        if (tool !== undefined) {
          this.publish({
            type: 'tool.ended',
            botId: turn.botId,
            taskId,
            tool: toToolEventDto(tool),
          });
        }
        return;
      }
      case 'usage': {
        turn.lastUsage = { used: event.used, size: event.size, at: this.now().toISOString() };
        const usage = this.store.usage.add(taskId, event.used, event.size, this.now());
        this.publish({
          type: 'usage',
          botId: turn.botId,
          taskId,
          usage: toUsageDto(usage),
        });
        return;
      }
      case 'draft_reset': {
        if (turn.sessionId === null) return;
        if(turn.delegated)turn.assignmentDraft={text:'',committed:false};
        this.publish({
          type: 'draft.reset',
          botId: turn.botId,
          taskId,
          sessionId: turn.sessionId,
          ...(event.attemptId === undefined ? {} : { attemptId: event.attemptId }),
        });
        return;
      }
      case 'draft_delta': {
        if (turn.sessionId === null) return;
        if(turn.delegated && event.kind==='text'){
          const prior=turn.assignmentDraft;
          turn.assignmentDraft={text:(prior?.committed?'':prior?.text??'')+event.text,committed:false};
        }
        this.publish({
          type: 'draft.delta',
          botId: turn.botId,
          taskId,
          sessionId: turn.sessionId,
          kind: event.kind,
          text: event.text,
          ...(event.attemptId === undefined ? {} : { attemptId: event.attemptId }),
        });
        return;
      }
      case 'draft_commit': {
        if (turn.sessionId === null) return;
        if(turn.delegated)turn.assignmentDraft={text:event.text || turn.assignmentDraft?.text || '',committed:true};
        this.publish({
          type: 'draft.commit',
          botId: turn.botId,
          taskId,
          sessionId: turn.sessionId,
          text: event.text,
        });
        return;
      }
      default:
        return;
    }
  }

  private finalizeTurn(bot: BotManifest, taskId: string, status: TaskStatus, turn: ActiveTurn): void {
    if (turn.delegated) {
      this.finalizeDelegated(taskId, status, turn.error, turn.lastUsage);
      return;
    }
    this.finalize(bot, taskId, status, turn.lastUsage, turn.errorCode);
  }

  private finalize(
    bot: BotManifest,
    taskId: string,
    status: TaskStatus,
    lastUsage: { used: number; size: number; at: string } | null,
    failureCode: ClassifiedFailure['code'] | null = null,
  ): void {
    const current = this.store.tasks.get(taskId);
    if (current === undefined || current.status !== 'running') return;
    this.cancelPendingApprovals(taskId);
    this.recordLastContext(taskId, lastUsage);
    const errorCode = status === 'failed' ? failureCode : null;
    const finished = this.store.tasks.finish(
      taskId,
      status,
      this.now().toISOString(),
      errorCode,
    );
    this.publish({
      type: 'task.updated',
      botId: bot.id,
      taskId,
      task: toTaskDto(finished),
    });
    const turn = this.active.get(bot.id);
    if (turn !== undefined && turn.taskId === taskId) {
      if (turn.fallbackTimer !== undefined) clearTimeout(turn.fallbackTimer);
      turn.fallbackTimer = undefined;
      this.active.delete(bot.id);
    }
    this.runningTaskIds.set(bot.id, null);
    this.setStatus(
      bot.id,
      errorCode === 'harness_unavailable' ? 'error' : 'idle',
    );
    recordResult(this.store.db,finished.id,finished.status,this.now());
    this.hooks?.onParentFinished(finished, finished.status);
  }

  private finalizeDelegated(
    taskId: string,
    status: TaskStatus,
    error: string | null | undefined,
    lastUsage: { used: number; size: number; at: string } | null,
  ): void {
    const current = this.store.tasks.get(taskId);
    if (current === undefined || current.status !== 'running') return;
    this.cancelPendingApprovals(taskId);
    this.recordLastContext(taskId, lastUsage);
    const finished = this.store.tasks.finish(taskId, status, this.now().toISOString());
    const turn = this.delegatedActive.get(taskId);
    if (turn !== undefined) {
      if (turn.fallbackTimer !== undefined) clearTimeout(turn.fallbackTimer);
      turn.fallbackTimer = undefined;
      this.delegatedActive.delete(taskId);
    }
    this.publish({
      type: 'task.updated',
      botId: current.botId,
      taskId,
      task: toTaskDto(finished),
    });
    this.hooks?.onChildFinished(finished, error ?? turn?.error ?? null);
  }

  /** Persists the last usage sample of the turn that just ended, if it reported one. */
  private recordLastContext(
    taskId: string,
    usage: { used: number; size: number; at: string } | null,
  ): void {
    if (usage === null) return;
    this.store.tasks.setLastContext(taskId, usage.used, usage.size);
    this.store.usage.addRound(taskId, usage.used, usage.size, new Date(usage.at));
  }

  private appendBotMessage(
    botId: string,
    taskId: string,
    content: string,
  ): MessageRecord {
    const message = this.store.messages.append({
      id: randomUUID(),
      botId,
      taskId,
      role: 'bot',
      kind: 'text',
      content,
      createdAt: this.now().toISOString(),
    });
    this.segmentation.recordBotSymbols(taskId, content);
    this.publish({type:'message.created',botId,taskId,message:toMessageDto(message)});
    return message;
  }

  private appendSystem(
    botId: string,
    taskId: string | null,
    kind: 'notice' | 'approval',
    content: string,
    meta?: JsonRecord,
  ): MessageRecord {
    const message = this.store.messages.append({
      id: randomUUID(),
      botId,
      taskId,
      role: 'system',
      kind,
      content,
      ...(meta === undefined ? {} : { meta }),
      createdAt: this.now().toISOString(),
    });
    this.publish({type:'message.created',botId,taskId,message:toMessageDto(message)});
    return message;
  }

  /**
   * Entry point for a custom {@link HarnessDriver} permission callback. Blocks
   * until the user decides, the server timeout fires (reject), or the owning
   * task ends (cancelled).
   */
  handlePermissionRequest(
    bot: BotManifest,
    request: PermissionRequest,
    task: TaskRecord,
  ): Promise<PermissionDecision> {
    return this.requestApproval(bot, request, task);
  }

  private async requestApproval(
    bot: BotManifest,
    request: PermissionRequest,
    task: TaskRecord,
  ): Promise<PermissionDecision> {
    const sourceTask = this.store.tasks.get(task.id) ?? task;
    if (sourceTask.status !== 'running') return 'reject';
    const rootTask = this.rootTaskOf(sourceTask);
    const sourceBot = this.registry.get(sourceTask.botId) ?? bot;
    const rootBot = this.registry.get(rootTask.botId) ?? sourceBot;
    const approvalId = randomUUID();
    const options = request.options.map((option) => ({
      optionId: option.optionId,
      name: option.name,
      kind: option.kind,
    }));
    const record = this.store.approvals.add({
      id: approvalId,
      taskId: sourceTask.id,
      toolCallId: request.toolCallId,
      request: {
        toolCallId: request.toolCallId,
        title: request.title ?? null,
        rawInput: request.rawInput ?? null,
        options,
        botId: sourceBot.id,
        taskId: sourceTask.id,
      },
      decision: null,
      decidedAt: null,
      decidedBy: null,
    });
    const approval = this.approvalDto(record);
    const content = `需要你批准：${approval.title ?? approval.toolCallId}`;
    const message = this.store.messages.append({
      id: randomUUID(),
      botId: rootBot.id,
      taskId: rootTask.id,
      role: 'system',
      kind: 'approval',
      content,
      meta: this.approvalMeta(approval),
      createdAt: this.now().toISOString(),
    });
    this.publish({
      type: 'message.created',
      botId: rootBot.id,
      taskId: rootTask.id,
      message: toMessageDto(message),
    });
    this.setStatus(rootBot.id, 'awaiting_approval');
    this.publish({
      type: 'approval.requested',
      botId: rootBot.id,
      taskId: rootTask.id,
      approvalId,
      toolCallId: request.toolCallId,
      title: approval.title,
      rawInput: approval.rawInput,
      options,
      approval,
    });

    return new Promise<PermissionDecision>((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.settleApproval(approvalId, 'reject', 'timeout', false);
        } catch {
          // The task may have ended between the check and the timer.
        }
      }, this.approvalTimeoutMs);
      timer.unref();
      this.pendingApprovals.set(approvalId, {
        resolve,
        timer,
        messageId: message.id,
        sourceTaskId: sourceTask.id,
        rootTaskId: rootTask.id,
        rootBotId: rootBot.id,
      });
    });
  }

  /** Pending approvals, oldest first. `all` includes decided rows. */
  listApprovals(status: 'pending' | 'all' = 'pending'): ApprovalDto[] {
    const records = status === 'pending' ? this.store.approvals.listPending() : this.store.approvals.list();
    return records.map((record) => this.approvalDto(record));
  }

  /** Pending approval count per root bot, used by `GET /api/bots`. */
  pendingApprovalCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const record of this.store.approvals.listPending()) {
      const rootBotId = this.approvalDto(record).rootBotId;
      counts[rootBotId] = (counts[rootBotId] ?? 0) + 1;
    }
    return counts;
  }

  /** Applies a user decision. Duplicates are 409 and ended tasks are 410. */
  decideApproval(id: string, decision: 'allow' | 'reject'): ApprovalDto {
    const record = this.store.approvals.get(id);
    if (record === undefined) throw new AppError(404, 'approval_not_found', `unknown approval "${id}"`);
    const task = this.store.tasks.get(record.taskId);
    if (task === undefined || task.status !== 'running') {
      throw new AppError(410, 'task_ended', 'the task for this approval has already ended');
    }
    if (record.decision !== null) {
      throw new AppError(409, 'approval_decided', 'this approval has already been decided');
    }
    const settled = this.settleApproval(id, decision, 'user', true);
    if (settled === undefined) throw new AppError(404, 'approval_not_found', `unknown approval "${id}"`);
    return settled;
  }

  private settleApproval(
    id: string,
    decision: ApprovalDecision,
    decidedBy: string,
    requireRunning: boolean,
  ): ApprovalDto | undefined {
    const record = this.store.approvals.get(id);
    if (record === undefined) return undefined;
    if (record.decision !== null) return this.approvalDto(record);
    const task = this.store.tasks.get(record.taskId);
    if (requireRunning && (task === undefined || task.status !== 'running')) {
      throw new AppError(410, 'task_ended', 'the task for this approval has already ended');
    }
    const decidedAt = this.now().toISOString();
    const pending = this.pendingApprovals.get(id);
    const updated = this.store.approvals.decide(id, decision, decidedAt, decidedBy);
    if (updated === undefined) return undefined;
    const approval = this.approvalDto(updated);
    const message =
      pending === undefined
        ? this.findApprovalMessage(id)
        : this.store.messages.get(pending.messageId);
    if (message !== undefined) this.store.messages.updateMeta(message.id, this.approvalMeta(approval));
    this.publish({
      type: 'approval.decided',
      botId: approval.rootBotId,
      taskId: approval.rootTaskId,
      approval,
    });
    if (pending !== undefined) {
      clearTimeout(pending.timer);
      this.pendingApprovals.delete(id);
      pending.resolve(decision);
    }
    if (decision !== 'cancelled') this.refreshApprovalStatus(approval.rootBotId);
    return approval;
  }

  private cancelPendingApprovals(taskId: string): void {
    for (const [id, pending] of [...this.pendingApprovals]) {
      if (pending.sourceTaskId !== taskId && pending.rootTaskId !== taskId) continue;
      try {
        this.settleApproval(id, 'cancelled', 'system', false);
      } catch {
        // A pending approval must never block task finalization.
      }
    }
  }

  private refreshApprovalStatus(rootBotId: string): void {
    const stillPending = [...this.pendingApprovals.values()].some(
      (pending) => pending.rootBotId === rootBotId,
    );
    if (stillPending) {
      this.setStatus(rootBotId, 'awaiting_approval');
      return;
    }
    const running = this.store.tasks.findRunning(rootBotId);
    this.setStatus(rootBotId, running === undefined ? 'idle' : 'working');
  }

  private rootTaskOf(task: TaskRecord): TaskRecord {
    let current = task;
    const seen = new Set<string>([current.id]);
    while (current.parentTaskId !== null) {
      const parent = this.store.tasks.get(current.parentTaskId);
      if (parent === undefined || seen.has(parent.id)) break;
      seen.add(parent.id);
      current = parent;
    }
    return current;
  }

  private approvalDto(record: ApprovalRecord): ApprovalDto {
    const request = record.request;
    const sourceTask = this.store.tasks.get(record.taskId);
    const requestBotId = typeof request.botId === 'string' ? request.botId : undefined;
    const sourceBotId = requestBotId ?? sourceTask?.botId ?? '';
    const sourceBot = this.registry.get(sourceBotId);
    const rootTask = sourceTask === undefined ? undefined : this.rootTaskOf(sourceTask);
    const rootBotId = rootTask?.botId ?? sourceBotId;
    const requestTaskId = typeof request.taskId === 'string' ? request.taskId : record.taskId;
    return {
      id: record.id,
      botId: sourceBotId,
      taskId: requestTaskId,
      rootTaskId: rootTask?.id ?? requestTaskId,
      sourceBotId,
      sourceBotName: sourceBot?.name ?? sourceBotId,
      rootBotId,
      delegated: sourceTask?.delegated ?? false,
      toolCallId: record.toolCallId,
      title: typeof request.title === 'string' ? request.title : null,
      rawInput: request.rawInput ?? null,
      options: Array.isArray(request.options)
        ? request.options.flatMap((option) => {
            if (typeof option !== 'object' || option === null || Array.isArray(option)) return [];
            const entry = option as Record<string, unknown>;
            if (typeof entry.optionId !== 'string' || typeof entry.name !== 'string') return [];
            return [{
              optionId: entry.optionId,
              name: entry.name,
              kind: typeof entry.kind === 'string' ? entry.kind : '',
            }];
          })
        : [],
      decision:
        record.decision === 'allow' || record.decision === 'reject' || record.decision === 'cancelled'
          ? record.decision
          : null,
      decidedAt: record.decidedAt,
      decidedBy: record.decidedBy,
    };
  }

  private approvalMeta(approval: ApprovalDto): JsonRecord {
    return {
      approvalId: approval.id,
      toolCallId: approval.toolCallId,
      title: approval.title,
      rawInput: approval.rawInput,
      options: approval.options,
      sourceTaskId: approval.taskId,
      sourceBotId: approval.sourceBotId,
      sourceBotName: approval.sourceBotName,
      rootTaskId: approval.rootTaskId,
      rootBotId: approval.rootBotId,
      delegated: approval.delegated,
      decision: approval.decision,
      decidedAt: approval.decidedAt,
      decidedBy: approval.decidedBy,
    };
  }

  private findApprovalMessage(approvalId: string): MessageRecord | undefined {
    return this.store.messages
      .listByKind('approval')
      .find((message) => message.meta?.['approvalId'] === approvalId);
  }

  private recordCrash(bot: BotManifest, event: CrashedEvent): void {
    const turn = this.active.get(bot.id);
    if (turn === undefined) return;
    if (event.key !== bot.id) return;
    turn.crashNoticed = true;
    const exit = `code=${event.code ?? 'null'}，signal=${event.signal ?? 'null'}`;
    // A process that exits before this turn has a session never started properly: report it as unavailable.
    const startup = turn.sessionReady !== true;
    const code = startup ? 'harness_unavailable' : 'harness_crashed';
    turn.errorCode = code;
    const failure: ClassifiedFailure = { code, detail: '' };
    this.appendSystem(
      bot.id,
      turn.taskId,
      'notice',
      startup
        ? `运行环境没有启动成功。检查 dsh 是否可用后重试。（harness 进程启动后退出 ${exit}）`
        : `这一轮中断了，已保留之前的内容。（harness 进程异常退出 ${exit}；下一条消息会自动重启进程）`,
      failureMeta(failure),
    );
  }

  private setStatus(botId: string, status: BotStatus): void {
    const runningTaskId = this.runningTaskIds.get(botId) ?? null;
    const previous = this.statuses.get(botId);
    this.statuses.set(botId, status);
    if (previous === status) return;
    this.publish({ type: 'bot.status', botId, status, runningTaskId });
  }

  private publish(input: EventInput): ServerEvent {
    return this.bus.publish(input);
  }
}
