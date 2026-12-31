/**
 * Wire types for the Chives HTTP API and SSE stream. This module is type-only:
 * it has no runtime imports so the web app can `import type` from
 * `@chives/server/protocol` without pulling server code into its bundle.
 */

type RotationSector={name:string;alert:string;price:number;above:boolean;weak:boolean;fading:boolean;
  rising:boolean;excess:number|null;share:number|null;ratio:number|null;picks:string[]};
type RotationEquity={name:string;sector:string;price:number;change:number|null;safe:boolean;lead:number|null;quality:number|null;
  disclosure:number;flow:number|null;percentile:number|null;change5:number|null;flowExit:boolean};
export type RotationFrame={day:string;market:number;market5:number;complete:boolean;count:number;missing:string[];
  riskHash:string;factorDay:string;financingDay:string|null;sectors:Record<string,RotationSector>;stocks:Record<string,RotationEquity>};

export type BotStatus = 'idle' | 'starting' | 'working' | 'awaiting_approval' | 'error';

export const fundCreationLimits = {
  packageFormat: 2,
  introductionMin: 1,
  introductionMax: 100,
  guideHan: { single: 160, composite: 300 },
  introVideoBytes: 8*1024*1024,
  packageRequestBytes: 12*1024*1024,
} as const;
export const fundProfileTabs = ['memory','identity','capabilities','files'] as const;
// Keep 今年以来 readable in existing cards and signed packages. The workbench hides this legacy option.
export const fundPerformancePeriods = ['历史以来','近1年','近半年','近3月','近1月','今年以来'] as const;
export const fundBoardStages = ['watch','tracking','qualified','planned','holding','risk','exited'] as const;
export type FundCardDefaults = {
  profileTab:(typeof fundProfileTabs)[number];
  performancePeriod:(typeof fundPerformancePeriods)[number];
  boardStage:(typeof fundBoardStages)[number];
  layout?:{id:StrategyBoardStage;label:string}[]|undefined;
};

/** Right-hand panels a bot may opt into, in display order. */
export type BotPanel = 'market' | 'portfolio' | 'watches' | `strategy:${string}`;

export type TaskStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';

/** Stable failure classes written to `tasks.error_code` and notice `meta.code`. */
export type FailureCode =
  | 'harness_unavailable'
  | 'harness_crashed'
  | 'model_quota'
  | 'model_auth'
  | 'network'
  | 'engine_unavailable'
  | 'timeout'
  | 'unknown';

export type MessageRole = 'user' | 'bot' | 'system';

export type MessageKind =
  | 'text'
  | 'proactive'
  | 'delegation'
  | 'approval'
  | 'deliverable'
  | 'notice';

export type ToolStatus = 'running' | 'completed' | 'failed';

export interface BotAvatar {
  emblem: string;
  tone: string;
}

export interface BotPortraitDto {
  id: string;
  name: string;
  group: 'man' | 'woman';
}

export interface BotWorkbenchSection {
  kind: 'identity' | 'tasks' | 'activity';
  title?: string | undefined;
}

export interface FundPerformanceSummary {
  /** Latest verified equity divided by initial simulated capital. */
  fundNetAssetValue: number | null;
  /** Compounded annual return as a ratio, available after one year of verified valuations. */
  fundAnnualizedReturn: number | null;
}

export interface BotSummary extends Partial<FundPerformanceSummary> {
  fundIntroduction?:string;
  trashed?: boolean;
  fundCards?: FundCardDefaults;
  fundBoard?: 'official-wave' | 'strategy';
  /** The registered operating role. Legacy clients may receive summaries without it. */
  type?: 'advisor' | 'fund' | 'assistant';
  workbench?: BotWorkbenchSection[];
  /** Older workbenches have no employment preference. */
  hired?: boolean;
  permanent?: boolean;
  custom?: boolean;
  headline?: string;
  id: string;
  name: string;
  englishName?: string;
  englishTitle?: string;
  role: string;
  avatar: BotAvatar;
  portraitId?: string;
  capabilityTags?: string[];
  skills: string[];
  mcp: string[];
  model: string;
  /** What the UI shows for `model`; `default` resolves to the server route's model. */
  modelDisplayName?: string;
  /** Absolute path of this bot's workspace. */
  workspacePath?: string;
  canDelegateTo: string[];
  background: boolean;
  status: BotStatus;
  runningTaskId: string | null;
  /** Pending approvals routed to this bot, including its delegated children. */
  pendingApprovals: number;
  /** Number of bot-level memories, shown on the overview card. */
  memoryCount?: number;
  /** File mtime of the most recently changed memory, ISO or null. */
  memoryUpdatedAt?: string | null;
  /** Enabled routines for this bot, shown on the overview card. */
  proactiveCount?: number;
  /** Active watches owned by this bot. */
  watchCount?: number;
  watchedSecurityCount?: number;
  /** Unread notifications for this bot, shown as a dot in the bot list. */
  unreadNotifications?: number;
  /** Running report-back delegations initiated by this bot while it is idle. */
  waitingDelegations?: number;
  /** Active assignments being executed for other bots. */
  incomingDelegations?: number;
  /** Right-hand panels this bot shows in the conversation view, in order. */
  panels: BotPanel[];
}

export function isFundBot(bot: Pick<BotSummary, 'type' | 'panels'> | null | undefined): boolean {
  if (!bot) return false;
  return bot.type !== undefined
    ? bot.type === 'fund'
    : bot.panels.some(panel => panel.startsWith('strategy:'));
}

export function compareBotNetAssetValues(
  left: Pick<BotSummary,'id'|'fundNetAssetValue'>,
  right: Pick<BotSummary,'id'|'fundNetAssetValue'>,
): number {
  if (left.id === 'advisor' || right.id === 'advisor') return Number(right.id === 'advisor') - Number(left.id === 'advisor');
  const a = left.fundNetAssetValue, b = right.fundNetAssetValue;
  if (a == null || b == null) return Number(a == null) - Number(b == null);
  return b - a || left.id.localeCompare(right.id);
}

export interface StrategyPoolRow {
  code: string;
  name?: string | null;
  rank?: number | null;
  status?: string | null;
  priority?: string | null;
  priority_date?: string | null;
  score?: number | null;
  k?: number | null;
  vr?: number | null;
  hb?: number | null;
  t_star?: string | null;
  p_star?: number | null;
  s1_status?: string | null;
  s2_status?: string | null;
  support_score?: number | null;
  ma_score?: number | null;
  time_score?: number | null;
  volume_score?: number | null;
  basis?: number | null;
  hmax?: number | null;
  gain?: number | null;
  drawdown?: number | null;
  base_score?: number | null;
  deduction?: number | null;
  ma10_count?: number | null;
  ma10_obs_left?: number | null;
}

export interface StrategyPoolsDto {
  ok?: boolean;
  strategy: string;
  name: string;
  description?: string;
  date: string;
  latest_date: string | null;
  spec_version?: string | null;
  status: string;
  counts: { first: number; main: number };
  pools: { first: StrategyPoolRow[]; main: StrategyPoolRow[] };
}

export interface BotSkillInfo {
  name: string;
  /** First sentence of the skill's `description` frontmatter; empty when unavailable. */
  description: string;
}

export interface BotDelegateInfo {
  id: string;
  name: string;
}

export type MemoryKind = 'preference' | 'view' | 'fact' | 'note';
export type MemorySource = 'capture' | 'tool' | 'user';

export interface BotMemoryItem {
  slug: string;
  title: string;
  description: string;
  kind: MemoryKind;
  writtenAt: string;
  expiresAt: string | null;
  expired: boolean;
  source: MemorySource;
  sourceTaskId: string | null;
  body: string;
}

export interface BotMemoryList {
  count: number;
  /** Per-bot hard cap, so the UI can say "3/200". */
  limit: number;
  items: BotMemoryItem[];
  available: boolean;
  updatedAt: string | null;
}

export interface BotWorkspaceInfo {
  /** Absolute path of `<dataDir>/bots/<botId>/workspace`. */
  path: string;
  fileCount: number;
  totalBytes: number;
}

export interface BotProfile {
  hostName?:string;
  modelSource?:'configured'|'reported'|'unknown';
  hostDefault?:string;
  kernel?: 'dsh';
  bot: BotSummary;
  role: string;
  /** First paragraph of the bot's persona, without the shared rules. */
  personaSummary: string;
  skills: BotSkillInfo[];
  mcp: string[];
  tools: { code: 'sandboxed'; write: 'workspace-only' };
  canDelegateTo: BotDelegateInfo[];
  routines: RoutineDto[];
  /** Active first, then triggered/expired/cancelled. */
  watches?: WatchDto[];
  memoryPolicy: { user: 'read' | 'none'; bot: 'read-write' | 'read' | 'none' };
  userAccess?: {read: boolean; portfolio: boolean; canManage: boolean; workspaceWrite?:boolean};
  resources?: {tools:number;databases:number;strategies:number};
  fundIdentity?: {fullId:string|null;origin:string|null;parent:string|null;release:string;strategyVersion:string};
  tradingGuard: boolean;
  /** Display name: the manifest model, or the server's default route model. */
  model: string;
  workspace: BotWorkspaceInfo;
  recentDeliverables: DeliverableDto[];
  memory: BotMemoryList;
  /** Manifest values, used by "restore defaults" in the editor. */
  defaults: { name: string; avatar: BotAvatar };
}

export interface RoutineScheduleDto {
  cron?: string;
  tz?: string;
  every_minutes?: number;
  once_at?: string;
}

export type RoutineSource = 'manifest' | 'user';

export interface RoutineDto {
  id: string;
  botId: string;
  source: RoutineSource;
  title: string;
  schedule: RoutineScheduleDto;
  /** Human description such as「工作日 08:30（北京时间）」. */
  scheduleText: string;
  prompt: string;
  /** First 120 characters of the prompt. */
  promptSummary: string;
  tradingDaysOnly: boolean;
  enabled: boolean;
  createdAt: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
}

export interface AlertEventDto {
  id: number;
  source: string;
  alertId: number;
  alertTs: string | null;
  code: string | null;
  name: string | null;
  ruleId: string | null;
  status: 'started' | 'skipped';
  reason: string | null;
  taskId: string | null;
  createdAt: string;
}

export interface ProactiveSettingsDto {
  enabled: boolean;
  autoAnalysis: boolean;
  observeOnly: boolean;
  browserNotify: boolean;
  systemNotify: boolean;
  importantOnly: boolean;
  channelAdvice?: boolean;
}

export type WatchStatus = 'active' | 'triggered' | 'expired' | 'cancelled';
export type WatchActor = 'user' | 'bot' | 'system';

export interface WatchDto {
  id: string;
  botId: string;
  code: string;
  name: string;
  label: string;
  note: string;
  /** One human line including conditions and the expiry date. */
  conditionText: string;
  /** Empty when the plan has no give-up conditions. */
  giveUpText: string;
  repeat: boolean;
  status: WatchStatus;
  enabled?: boolean;
  engineState: string | null;
  lastPrice: number | null;
  /** `engine_unreachable` while chives-radar is down; cleared after reconciliation. */
  syncError: string | null;
  createdTaskId: string | null;
  updatedTaskId: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  triggeredAt: string | null;
  triggerTaskId: string | null;
  cancelledBy: WatchActor | null;
}

export interface WatchHistoryDto {
  id: number;
  kind: string;
  actor: WatchActor;
  taskId: string | null;
  detail: string | null;
  createdAt: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface WatchDetailDto {
  watch: WatchDto;
  history: WatchHistoryDto[];
}

export type NotificationLevelDto = 'info' | 'important' | 'urgent';

export interface BotActivity {
  id: string;
  kind: 'reply' | 'notification';
  title: string;
  taskId: string;
  messageId: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface BotActivityPage {
  entries: BotActivity[];
  next: { createdAt: string; id: string } | null;
}

export type WatchInboxKind = 'condition' | 'analysis';
export interface AdviceItem { messageId:string; title:string; summary:string; kind:string; createdAt:string }
export interface WatchInboxItem {
  botId?:string;
  id:string;
  taskId:string|null;
  messageId:string|null;
  title:string;
  body:string;
  createdAt:string;
  readAt:string|null;
}
export interface WatchInboxPage { entries:WatchInboxItem[]; next:string|null }

export interface NotificationDto {
  inboxKind?: 'system' | 'completion' | 'inspiration' | null;
  messageId?: string | null;
  id: string;
  botId: string;
  botName?: string;
  taskId: string;
  title: string;
  body: string;
  level: NotificationLevelDto;
  createdAt: string;
  readAt: string | null;
}

export interface SettingsProfileDto {
  available: boolean;
  /** Profile fields exactly as returned by profile_get. */
  fields: Record<string, unknown>;
  timestamps: Record<string, string>;
  updatedAt: string | null;
  /** Why the profile service is unavailable; never contains credentials. */
  error: string | null;
}

export interface ModelChoiceDto {
  value: string;
  name: string;
  description?: string;
}

export interface ModelSettingsDto {
  selected: string | null;
  options: ModelChoiceDto[];
}

export type ModelApiDto = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'openai-codex-subscription';

export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface ModelTuning { reasoningEffort?: ReasoningEffort; fastMode?: boolean }
export interface ModelReceipt {
  at:string; requestedModel:string; requestedEffort:string|null; requestedTier:string|null;
  model:string|null; effort:string|null; tier:string|null;
}
export interface ModelCapabilities { efforts: ReasoningEffort[]; fast: boolean }

/** A saved connection may expose multiple models through the signed-in dsh subscription. */
export interface ComposerModelChoice extends ModelCapabilities {
  subscription: boolean;
  connection: string;
  label: string;
  model: string;
  defaults: ModelTuning;
}
export interface ComposerModelState {
  model: string;
  connection: string;
  followsGlobal: boolean;
  tuning: ModelTuning;
}
export interface ComposerModelMenu {
  current: ComposerModelState;
  global: ComposerModelState;
  choices: ComposerModelChoice[];
  subscriptionUnavailable: boolean;
  receipt: ModelReceipt | null;
}

/** The settings-page model endpoint. The API key is write-only and never appears here. */
export interface ModelProviderDto extends ModelTuning {
  baseURL: string;
  api: ModelApiDto;
  model: string;
  displayName?: string;
  website?: string;
  notes?: string;
  contextWindow?: number;
  maxTokens?: number;
  deepseekThinking: boolean;
  keyConfigured: boolean;
  /** Saved and keyed: new bot processes use it instead of the launcher's overlay. */
  active: boolean;
}

export interface ModelKeyDto {
  name: string;
  configured: boolean;
}

export type SettingsTheme = 'dark' | 'light' | 'system';
export type ChangeColorMode = 'red-up' | 'green-up';

export interface AppearanceSettingsDto {
  theme: SettingsTheme;
  changeColor: ChangeColorMode;
}

export type ProcessHealth = 'running' | 'not_started' | 'error';

export interface SystemProcessDto {
  id: string;
  name: string;
  description: string;
  process: ProcessHealth;
}

export interface RuntimeBotDto {
  activity?:BotStatus;
  id: string;
  name: string;
  process: ProcessHealth | 'inactive';
  role: string;
  emblem: string;
}

export interface EngineHealthDto {
  engineId?: string;
  port: number;
  healthy: boolean;
  process?: ProcessHealth;
  readiness?: 'ready'|'standby'|'degraded';
  detail?: string;
}

export interface RadarQuoteStatus {
  at:string;
  tracked:number;
  fresh:number|null;
  scopes:Record<'condition'|'followed'|'held'|'fund-holding'|'candidate'|'order',number>;
}

export interface CompassInputStatus {
  state:'ready'|'stale'|'missing'|'fallback';
  source:string;
  asOf:string|null;
  reason?:string;
}

export interface CompassStatus {
  session:MarketSession;
  checkedAt:string;
  day:string|null;
  inputs: Record<'indexes'|'breadth'|'sentiment'|'activity'|'style'|'industry'|'benchmark',CompassInputStatus>;
}

export type FundTaskCheck = {outcome:'checked'|'failed';at:string};

export interface FundRuntimeStatus {
  workbench?:{live:string;events:string;daily:string;issue:string;eventIssue:string;dailyIssue:string;
    checkedThrough:string|null;preparedAt:number|null;retry:number|null;preparing:boolean;current:boolean};
  minute?:boolean;
  observed?:number;
  review?:{status:string;at?:string;enabled:boolean};
  monitor?:{label:string;issue:boolean};
  id:string;
  status:string;
  note:string;
  date:string|null;
  pending:number;
  task:FundTaskCheck|null;
  hasIssue:boolean;
}

export interface RuntimeSchedule {
  name:string; enabled:boolean; process:ProcessHealth; pid:number|null; busySince:number|null;
  intervalMs:number; nextAt:number|null; startedAt:number|null; completedAt:number|null;
  failedAt:number|null; recoveredAt:number|null; restarts:number;
}
export interface RuntimeSettingsDto {
  snapshot?:{at:number;version:string;pid:number;parent:number;supervised:boolean;guardAt:number|null;
    sessionDay:boolean;nextDay:string|null;settlement:string|null;guardEnabled:boolean;dailyEnabled:boolean;
    archive:{state:string;through:string|null}|null;advice:{enabled:boolean;sent:number;queued:number;researching:number;failed:boolean};
    guardEvents:string[];guardProblems:string[];guardRestarts:number;lastMinuteCheck:number;
    boards:{state:string;finishedAt?:string;lastClose?:string;missing:number};
    estimates:{day:string;working:number;done:number;error:number;queued:number}|null;
    historyAt:number;
    billing:{enabled:boolean;busy:boolean;checked:number;failed:boolean};
    entries:{total:number;ready:number;failed:number};watches:{total:number;checked:string|null;conditions:number};
    surge:boolean;corp:{at:number;ready:boolean;expected:number;verified:number}|null;
    delivery:'not_started'|'pending'|'caught_up'|'unavailable';bridge:'waiting'|'ready'|'error';
    reports:{open:boolean;close:boolean;pending:boolean};doctor:string|null;lab:boolean};
  schedules?:RuntimeSchedule[];
  marketSync?:{pending:number;problem:boolean;active:boolean;bots:{bot:string;seq:number;ack:number}[]}|null;
  canRestartWorkbench?: boolean;
  harness: {
    name: string;
    version: string | null;
    connected: boolean;
  };
  systems: SystemProcessDto[];
  bots: RuntimeBotDto[];
  radarQuotes?: RadarQuoteStatus|null;
  compass?: CompassStatus|null;
  historyEngine?: {installed:boolean;riskCached?:boolean;distributionsCached?:boolean;through?:string;bars:number;books:number;profiles:string[]};
  fundOperations?: {process:ProcessHealth;description:string;guard?:string;power?:string};
  fundRuntime?: FundRuntimeStatus[];
  collaboration?: {process:ProcessHealth;description:string};
  reasoning?: {process:ProcessHealth|'inactive';description:string};
  engines: EngineHealthDto[];
}

export interface StatusFailureDto {
  code: FailureCode;
  taskId: string;
  botId: string;
  /** User-facing notice text stored with the failure. */
  message: string;
  at: string;
}

/** Aggregated runtime status behind `GET /api/status`. */
export interface ChivesStatusDto {
  ok: true;
  updatedAt: string;
  harness: RuntimeSettingsDto['harness'] & { lastError: StatusFailureDto | null };
  engines: Array<EngineHealthDto & { name: string }>;
  network: { lastError: StatusFailureDto | null };
  /** Most recent `model_quota` / `model_auth` failure, across bots. */
  lastModelError: StatusFailureDto | null;
}

export interface DataLocationDto {
  path: string;
  bytes: number;
}

export interface ActiveRoutineDto extends RoutineDto {
  botAvatar?: BotAvatar;
  botName: string;
}

export type TaskLogDto={at:string;title:string;detail:string};

export type ManagedTaskDto =
  | {kind:'fund-review';id:string;botId:string;botName:string;botAvatar:BotAvatar;title:string;enabled:boolean;
      canEnable:boolean;conditionText:string;lastRunAt?:string;createdAt:string;weekday:number}
  | {kind:'advisor-service';weekdaysOnly?:boolean;id:string;botId:string;botName:string;botAvatar:BotAvatar;title:string;enabled:boolean;
      canEnable:boolean;conditionText:string;state?:string;lastRunAt?:string;createdAt:string}
  | {kind:'archive';id:string;botId:string;botName:string;botAvatar:BotAvatar;title:string;enabled:boolean;canEnable:boolean;conditionText:string;state:string;estimateState?:string;through:string|null;createdAt:string}
  | {kind:'technical';id:string;code:string;botId:string;botName:string;botAvatar:BotAvatar;title:string;enabled:boolean;
      canEnable:boolean;conditionText:string;state:string;checkedAt:string|null;sources:string[];pending:string;createdAt:string}
  | (ActiveRoutineDto & { kind: 'routine'; canEnable: boolean })
  | (WatchDto & {
      kind: 'watch';
      botName: string;
      botAvatar: BotAvatar;
      title: string;
      enabled: boolean;
      canEnable: boolean;
      rules: {
        when: Record<string, unknown>[];
        giveUp: Record<string, unknown>[];
        market: Record<string, unknown>[];
        match: 'any' | 'all';
      };
    });

export interface WorkspaceFileDto {
  /** Path relative to the bot workspace, with `/` separators. */
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  kind: DeliverableKind;
  /** Set when this file is a recorded deliverable, so the UI can open its preview. */
  deliverableId: string | null;
}

export interface WorkspaceFileList {
  /** Relative directory that was listed; empty means the workspace root. */
  dir: string;
  files: WorkspaceFileDto[];
}

export interface TaskDto {
  delegatedBy?: string;
  id: string;
  botId: string;
  title: string | null;
  status: TaskStatus;
  harnessSessionId: string | null;
  startedAt: string;
  endedAt: string | null;
  parentTaskId: string | null;
  depth: number;
  delegated: boolean;
  brief: string | null;
  /** End of the task segment; null while the segment can still be continued. */
  closedAt?: string | null;
  /** Title/conclusion from `task_summaries`, when the segment is closed. */
  summaryTitle?: string | null;
  summaryConclusion?: string | null;
  /** Debug-only injection stats from the first prompt of a new segment. */
  contextMeta?: Record<string, unknown> | null;
  lastContextUsed?: number | null;
  lastContextSize?: number | null;
  /** Stable failure class of the last failed turn; null on success and while running. */
  errorCode?: FailureCode | null;
}

export interface TaskSummaryDto {
  taskId: string;
  title: string;
  conclusion: string;
  keyNumbers: Array<{ label: string; value: string; source: string; asOf: string }>;
  deliverables: string[];
  openQuestions: string[];
  symbols: Array<{ code: string; name: string }>;
  createdAt: string;
  source: 'model' | 'fallback';
}

export interface MessageDto {
  id: string;
  botId: string;
  taskId: string | null;
  role: MessageRole;
  kind: MessageKind;
  content: string;
  meta: Record<string, unknown> | null;
  createdAt: string;
  seq: number;
}

export interface ToolEventDto {
  id: string;
  taskId: string;
  messageId: string | null;
  toolCallId: string;
  title: string;
  kind: string;
  rawInput: unknown;
  status: ToolStatus;
  output: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface UsageDto {
  taskId: string;
  at: string;
  used: number;
  size: number;
}

export type DeliverableKind =
  | 'markdown'
  | 'image'
  | 'csv'
  | 'json'
  | 'html'
  | 'pdf'
  | 'code'
  | 'other';

export interface DeliverableDto {
  id: string;
  taskId: string;
  /** Bot whose workspace contains the file (a delegated child for child files). */
  botId: string;
  /** Path relative to `<dataDir>/bots/<botId>/workspace`. */
  path: string;
  kind: DeliverableKind;
  size: number;
  createdAt: string;
}

/** One uploaded file attached to a user message. */
export interface MessageAttachmentDto {
  /** Path relative to the bot workspace, under `uploads/`. */
  path: string;
  name: string;
  size: number;
  kind: DeliverableKind;
}

export interface TimelinePage {
  /** Atomic snapshot of in-progress assignment text on the first page. */
  assignmentSnapshot?: {eventId:number; drafts:{taskId:string;text:string;committed:boolean}[]};
  /** One page in ascending `seq` order. */
  messages: MessageDto[];
  /** Tasks referenced by this page, deduplicated. */
  tasks: TaskDto[];
  /** Tool steps belonging to those tasks, in start order. */
  toolEvents: ToolEventDto[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
}

export interface SearchRange {
  /** Inclusive UTF-16 offset into `SearchSnippet.text`. */
  start: number;
  /** Exclusive UTF-16 offset into `SearchSnippet.text`. */
  end: number;
}

export interface SearchSnippet {
  docType: 'message' | 'summary' | 'deliverable';
  /** Message id, task summary task id, or deliverable id. */
  sourceId: string;
  /** Set when `docType` is `message`, so the UI can scroll to it. */
  messageId: string | null;
  /** Set when `docType` is `deliverable`, so the UI can open the preview. */
  deliverableId: string | null;
  text: string;
  ranges: SearchRange[];
  createdAt: string;
}

/** One task group in a bot-timeline search. Delegated child docs are folded into the root task. */
export interface SearchTaskGroup {
  taskId: string;
  botId: string;
  botName: string;
  title: string;
  lastActivityAt: string;
  startedAt: string;
  endedAt: string | null;
  /** Tool steps of the root task and its delegated descendants. */
  steps: number;
  summary: TaskSummaryDto | null;
  snippets: SearchSnippet[];
  /** All occurrences of every query term, not just the returned snippets. */
  hitCount: number;
  deliverables: DeliverableDto[];
  /** Root task plus its delegated descendants, used by "查看完整过程". */
  taskIds: string[];
  /** First message to scroll to for "在时间线里定位". */
  locateMessageId: string | null;
}

export interface SearchResponse {
  query: string;
  groups: SearchTaskGroup[];
  /** Groups before `limit` was applied. */
  totalGroups: number;
  totalHits: number;
}

export interface TaskDetail {
  task: TaskDto;
  toolEvents: ToolEventDto[];
  usage: UsageDto[];
  /** One entry per turn: that turn's last usage sample. */
  contextUsage: UsageDto[];
  /** Committed messages of this task, including a delegated child's final answer. */
  messages: MessageDto[];
  summary: TaskSummaryDto | null;
}

export type DelegationStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';

/** One `kind=delegation` message's state, mirrored in `MessageDto.meta`. */
export interface DelegationDto {
  delegationId: string;
  parentTaskId: string;
  targetBotId: string;
  targetBotName: string;
  childTaskId: string;
  brief: string;
  /** false for a fire-and-forget delegation read through `delegate_wait`. */
  reportBack: boolean;
  status: DelegationStatus;
  startedAt: string;
  endedAt: string | null;
  /** Verbatim child failure detail; null unless `status` is `failed`. */
  error: string | null;
}

export interface MessageAccepted {
  messageId: string;
  taskId: string;
}

export type ApprovalDecision = 'allow' | 'reject' | 'cancelled';

/**
 * One approval request. `taskId` is the task whose harness asked (a delegated
 * child for delegation-sourced approvals); `rootTaskId`/`rootBotId` identify
 * the timeline that owns the card and the badge count.
 */
export interface ApprovalDto {
  id: string;
  /** Bot that triggered the tool call (the delegated child for a child approval). */
  botId: string;
  taskId: string;
  rootTaskId: string;
  sourceBotId: string;
  sourceBotName: string;
  rootBotId: string;
  delegated: boolean;
  toolCallId: string;
  title: string | null;
  rawInput: unknown;
  options: Array<{ optionId: string; name: string; kind: string }>;
  decision: ApprovalDecision | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

export interface CancelAccepted {
  taskId: string;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

interface EventBase {
  /** Globally monotonic event id assigned by the server's EventBus. */
  id: number;
  at: string;
  botId: string;
}

export interface MessageCreatedEvent extends EventBase {
  type: 'message.created';
  taskId: string | null;
  message: MessageDto;
}

export interface TaskStartedEvent extends EventBase {
  type: 'task.started';
  taskId: string;
  task: TaskDto;
}

export interface TaskUpdatedEvent extends EventBase {
  type: 'task.updated';
  taskId: string;
  task: TaskDto;
}

export interface TaskClosedEvent extends EventBase {
  type: 'task.closed';
  taskId: string;
  /** Task after the summary title/closed_at were written. */
  task: TaskDto;
  summary: TaskSummaryDto;
}

export interface ToolStartedEvent extends EventBase {
  type: 'tool.started';
  taskId: string;
  tool: ToolEventDto;
}

export interface ToolEndedEvent extends EventBase {
  type: 'tool.ended';
  taskId: string;
  tool: ToolEventDto;
}

export interface DraftResetEvent extends EventBase {
  type: 'draft.reset';
  taskId: string;
  sessionId: string;
  attemptId?: string;
}

export interface DraftDeltaEvent extends EventBase {
  type: 'draft.delta';
  taskId: string;
  sessionId: string;
  kind: 'text' | 'reasoning';
  text: string;
  attemptId?: string;
}

export interface DraftCommitEvent extends EventBase {
  type: 'draft.commit';
  taskId: string;
  sessionId: string;
  text: string;
}

export interface UsageEvent extends EventBase {
  type: 'usage';
  taskId: string;
  usage: UsageDto;
}

export interface BotStatusEvent extends EventBase {
  type: 'bot.status';
  status: BotStatus;
  runningTaskId: string | null;
}

export interface BotUpdatedEvent extends EventBase {
  type: 'bot.updated';
  /** The merged summary after display-name/avatar overrides were applied. */
  bot: BotSummary;
}

export interface ApprovalRequestedEvent extends EventBase {
  type: 'approval.requested';
  /** The root task whose timeline shows the card. */
  taskId: string;
  approvalId: string;
  toolCallId: string;
  title: string | null;
  rawInput: unknown;
  options: Array<{ optionId: string; name: string; kind: string }>;
  approval: ApprovalDto;
}

export interface ApprovalDecidedEvent extends EventBase {
  type: 'approval.decided';
  /** The root task whose timeline shows the card. */
  taskId: string;
  approval: ApprovalDto;
}

export interface DelegationUpdatedEvent extends EventBase {
  type: 'delegation.updated';
  /** The initiating task whose timeline owns the delegation row. */
  taskId: string;
  delegation: DelegationDto;
  /** Child task state, so the row can show elapsed time without an extra fetch. */
  task?: TaskDto;
}

export interface DeliverableCreatedEvent extends EventBase {
  type: 'deliverable.created';
  /** The root task whose timeline shows the deliverable card. */
  taskId: string;
  deliverable: DeliverableDto;
}

export interface MemoryUpdatedEvent extends EventBase {
  type: 'memory.updated';
  action: 'created' | 'updated' | 'deleted';
  memory: BotMemoryItem | null;
  count: number;
}

export interface WatchCreatedEvent extends EventBase {
  type: 'watch.created';
  watch: WatchDto;
}

export interface WatchUpdatedEvent extends EventBase {
  type: 'watch.updated';
  watch: WatchDto;
}

export interface NotificationCreatedEvent extends EventBase {
  type: 'notification.created';
  notification: NotificationDto;
}

export interface ErrorEvent extends EventBase {
  type: 'error';
  taskId?: string;
  message: string;
  code?: string;
}

export type ServerEvent =
  | MessageCreatedEvent
  | TaskStartedEvent
  | TaskUpdatedEvent
  | TaskClosedEvent
  | ToolStartedEvent
  | ToolEndedEvent
  | DraftResetEvent
  | DraftDeltaEvent
  | DraftCommitEvent
  | UsageEvent
  | BotStatusEvent
  | (EventBase & {type:'roster.changed'})
  | (EventBase & {type:'fund.workbench'})
  | (EventBase & {type:'fund.net-values';values:Record<string,number|null>;annualizedReturns?:Record<string,number|null>})
  | BotUpdatedEvent
  | ApprovalRequestedEvent
  | ApprovalDecidedEvent
  | DelegationUpdatedEvent
  | DeliverableCreatedEvent
  | MemoryUpdatedEvent
  | WatchCreatedEvent
  | WatchUpdatedEvent
  | NotificationCreatedEvent
  | ErrorEvent;

/** `GET /api/dashboard/market`: the right-hand market panel. */
export type MarketSession = 'pre_open' | 'auction' | 'trading' | 'lunch_break' | 'closed' | 'holiday';

export interface MarketIndexDto {
  code: string;
  name: string;
  price: number | null;
  changePct: number | null;
  amountYuan: number | null;
  /** Close prices of today's 5-minute bars; empty when no series is available. */
  spark: number[];
}

export interface WorldIndexDto extends Pick<MarketIndexDto, 'code' | 'name' | 'price' | 'changePct' | 'spark'> {
  market: string;
  time: string | null;
}

export interface WorldDashboardDto {
  rows: WorldIndexDto[];
}

export interface MarketDashboardDto {
  indexes: MarketIndexDto[];
  /** Combined turnover of the two exchanges, in yuan. */
  amountYuan: number | null;
  breadth: { up: number | null; down: number | null; upRatioPct: number | null };
  limit: { limitUp: number | null; limitDown: number | null };
  /** Gateway data time (ISO with offset). */
  asOf: string;
  session: MarketSession;
  stale: boolean;
}

export interface PortfolioPositionDto {
  code: string;
  name: string;
  qty: number | null;
  costPrice: number | null;
  price: number | null;
  prevClose: number | null;
  changePct: number | null;
  marketValue: number | null;
  pnl: number | null;
  pnlPct: number | null;
  /** (price - prevClose) * qty; null when either quote field is missing. */
  todayPnl: number | null;
  priceAvailable: boolean;
}

export interface PortfolioSummaryDto {
  positionCount: number;
  pricedCount: number;
  unpricedCount: number;
  totalMarketValue: number | null;
  totalPnl: number | null;
  totalPnlPct: number | null;
  todayPnl: number | null;
  todayPnlPct: number | null;
}

export interface PortfolioDashboardDto {
  asOf: string | null;
  /** null when the user never set cash. */
  cash: number | null;
  summary: PortfolioSummaryDto;
  positions: PortfolioPositionDto[];
  unpriced: Array<{ code: string; name: string; reason: string }>;
  /** True when the holdings book has no positions. */
  empty: boolean;
  warnings: Array<{ code: string; message: string }>;
}

export { meetingSeats, meetingSeatNames } from "./meeting.js";
export type {Meeting,MeetingEntry,MeetingRound,MeetingSpeech,Seat,Ballot} from "./meeting.js";

export interface WavePool extends StrategyPoolRow {
  name: string;
  round_id: number;
  rank: number;
  score: number;
  status: string;
  k: number;
  entry_date: string | null;
  close: number | null;
}
export interface WaveStock {
  code:string; name:string; round:number; first?:WavePool; main?:WavePool;
  events:string[]; price:number|null; change:number|null; gap:number|null; volumeRatio:number|null;
  category?:string; reason?:string; since?:string; streak?:number;
  waveEntryAllowed?:boolean;
  exitChecks?: WaveStock['entryChecks'];
  entryChecks?: {
    stage: '股票池'|'观察'|'买入'|'退出'; label: string; operator?: 'gt'|'gte'|'lt'|'lte'|'eq';
    passed: boolean | null; actual: number | null; threshold: number | null;
  }[];
  evidence?: {score?:number|null; adjusted?:number|null; factor?:number|null; anchor?:number|null; target?:number|null; atr?:number|null; signalHigh?:number|null; recentHigh5?:number|null; knownAt?:string; source?:string; sector?:string; sectorPct?:number; stockPct?:number; breadth?:number; industryCount?:number; cashYield?:number|null; dividendYears?:number; dividendPerShare12m?:number|null; cashFlowCoverage?:number; fcfYield?:number; conversion?:number|null; cashflowPeriod?:string; roeMean?:number; debtPct?:number; pePct?:number; cashConversion?:number|null; fscore?:number|null; previousFscore?:number|null; priorRoa?:number|null;roa?:number|null;cfoTtm?:number|null;profitTtm?:number|null; fscoreChecks?:Record<string,boolean|null>; netAssets?:number|null; pbSectorPct?:number; scope?:string;
    sue?:number|null; quarterEps?:number; lastYearQuarterEps?:number; reportPeriod?:string; filingDay?:string;
    publishedAt?:string; firstKnownAt?:string; newFiling?:boolean; industryKnownAt?:string; announcementId?:string; announcementRank?:number; announcementSample?:number;
    revision?:string; membershipResearchOnly?:boolean; membershipSourceUpdateThrough?:string;
    profitKnownAt?:string; operatingCashFlowKnownAt?:string; dividendsKnownAt?:string; balanceKnownAt?:string;
    financingKnownAt?:string; peKnownAt?:string; valuationKnownAt?:string; previousMonthKnownAt?:string;
    correctionPeriod?:string; correctionId?:string; correctionPublishedAt?:string;
    earningsCorrections?:Record<string,{id:string;publishedAt:string;sue:number}>;
    valuePeriod?:string; valueAnnualPeriod?:string; valueProfitableYears?:number|null; valueAnnualProfit?:number|null;
    valueAnnualFlow?:number|null; valueBook?:number|null; valueTtmProfit?:number|null; valuePriorTtmProfit?:number|null;
    valueProfitChange?:number|null; peTtm?:number; pbMrq?:number; pbPct?:number; valueHasFiveYears?:boolean;
    valueTrendConfirmed?:boolean; valueThresholdMet?:boolean; valueRepaired?:boolean; valueRisk?:boolean;
    valuationExpectedDays?:number; valuationVerifiedDays?:number;
    signalVolume?:number|null; recentVolumeMax3?:number|null; recentHigh3?:number|null;
    mechanicalMetrics?:Record<string,number|null>};
}
export interface FundOrderBasis {
  source: 'decision' | 'settlement';
  events: string[];
  checks: NonNullable<WaveStock['entryChecks']>;
  snapshot: string;
  modelReason?: string;
  modelReasonSource?: 'model-selection';
}

export interface WaveDay {
  rotation?:RotationFrame;
  date:string; version:string; generated:string;
  coverage:{valid:number;expected:number;status:string;researchOnly?:boolean;researchAsOf?:string;componentIssues?:string[];
    membershipObservedAt?:string;membershipSourceUpdateThrough?:string;membershipRevision?:string};
  stocks:WaveStock[]; picks:string[];
}

export type StrategyBoardStage=(typeof fundBoardStages)[number];
export interface StrategyBoardRow extends WaveStock {
  historyDate?:string;
  historyStage?:'watch'|'qualified'|'exited';
  historySource?:'历史模拟'|'模拟经营';
  exitPrice?:number;
  stage:StrategyBoardStage;
  status?:string;
  shares?:number;
}
export interface StrategyWorkbenchBoard {
  activity?:string[];
  replayThrough?:string;
  replayDate?:boolean;
  replaySignals?:Record<string,number>;
  historyIssue?:string;
  carried?:number;
  date:string;
  dates:string[];
  version:string;
  coverage:WaveDay['coverage'];
  total:number;
  stocks:StrategyBoardRow[];
  stageCounts:Record<StrategyBoardStage,number|null>;
  priorDate:string|null;
  accountDate:string|null;
}

export interface WaveDiagnosis {
  code: string;
  name: string | null;
  date: string;
  verified: boolean;
  stage: string;
  checks: {label: string; actual: string | number | null; rule: string; passed: boolean | null}[];
  formation: WaveDiagnosis['checks'];
  signals: string[];
  orderSignal: '买入候选' | '持仓退出' | null;
  recentEvents: {date: string; event: string; values: Record<string, unknown>}[];
}

export interface StrategyDiagnosis {
  date:string;
  version:string;
  coverage?:WaveDay['coverage'];
  dataGaps?:{code:string;name:string;reason:'missing-daily-bar'|'conflicting-daily-bar'}[];
  statementInputs?:{
    cutoff:string;
    reports:{kind:string;period:string;status:'available'|'no_eligible_rows'|'expired'|'captured_later'|'missing';
      rowsAtCutoff:number;lastCaptureByCutoff:string|null;firstCaptureAfterCutoff:string|null;
      firstResearchCaptureAfterCutoff?:string}[];
    hasDistributionRecords:boolean|null;
    industryObservedAt:string|null;
  };
  criteria:{
    stage:'股票池'|'观察'|'买入'|'退出'; label:string; operator?:'gt'|'gte'|'lt'|'lte'|'eq';
  }[];
  stocks:(WaveStock&{conditionValues:[boolean|null,number|null,number|null][]})[];
}

export interface FundReview {
  strategy:string; version:string; date:string; snapshot:string;
  checks:{label:string;state:'已核对'|'待核'|'触发';detail:string}[];
  focus?:{title:string;observations:{code:string;name:string;events:string[];
    metrics:Record<string,string|number|boolean>;source:string}[]};
  thinking?:{id:string;title:string;detail:string;codes:string[];snapshot:string}[];
  proposals:{id:string;title:string;days:string[];test:string;status:'待独立回测'}[];
}

export type ModelAccount =
  | {kind:'balance'; amounts:{value:string; currency:string}[]}
  | {kind:'weekly'; remaining:number; resetsAt:number}
  | {kind:'unavailable'; reason:'ram'|'unsupported'|'request'};

export type {FundStudy} from '../bots/fund-study.js';

export type StudyReview={date:string;start:string;end:string;stage:string;result:string;
  base:number|null;candidate:number|null;baseLoss:number|null;candidateLoss:number|null;sales:number|null};

export type FundSignalCheck={
  stage:'调研'|'买入'|'卖出'|'限制';
  label:string;actual:string;target:string;passed:boolean|null;why:string;status?:string;
};
export type FundSignalProof={
  asOf:string;source:string;reason:string;next:string;checks:FundSignalCheck[];
  state?:string;
  lastVerified?:{at:string;summary:string;checks:FundSignalCheck[]};
  hits:number;total:number;order:string;version:string;
};
