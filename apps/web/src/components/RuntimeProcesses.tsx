import { useEffect, useId, useState, type CSSProperties } from 'react';
import type { RuntimeSettingsDto } from '@chives/server/protocol';
import { BotAvatar } from '../brand/BotAvatar';
import { DeskIcon } from './SettingsNav';

const systems: Record<string, [icon: string, description: string]> = {
  l2: ['history', 'China A-Share Level-2 Archive：DuckDB 在线读取 Hugging Face 的 A 股 Level-2 十档行情、逐笔委托、逐笔成交，并派生开盘五档与资金流小表。'],
  core: ['kernels', '这是 Chives 的主服务，负责连接工作台与后台。它接收页面请求，管理会话、账户与任务调度，并把运行结果送回界面。工作台、总顾问、各基金经理和系统设置都通过核心服务工作。'],
  doctor: ['permissions', '这是 Chives 的健康巡检服务，定期检查引擎、数据目录、磁盘与配置状态。发现异常时，它会在工作台提供诊断和修复线索。本地服务页、工作台通知和本机用户用它排查运行故障。'],
  sync: ['appearance', '定期刷新动态看板和机会榜单，同步持仓、自选股、市场资讯及公司行动公告，供工作台、总顾问和基金经理使用。公开 Bot 的策略、研究和模拟交易由本机工作台自动同步到官方市场。私人持仓保留在本机。'],
  updates: ['updates', '这里显示 Chives 版本检查服务的运行状态。请在升级更新页核对当前版本。宿主 Agent 和模型由原应用管理。'],
};
const defaultIds:Record<number,string>={18975:'chives-radar',18976:'chives-compass',18977:'chives-signals',18972:'chives-data',18979:'chives-strategy'};
const engines: Record<string, [name: string, icon: string, description: string]> = {
  'chives-radar': ['Chives 雷达', 'risk', '这是 Chives 的实时行情服务，会合并相同证券的报价请求，检查报价时间，并为模拟委托优先保留开盘盘口。总顾问盯盘、自选股、持仓视图和基金经理的模拟撮合都使用雷达。'],
  'chives-compass': ['Chives 罗盘', 'history', '这是 Chives 的市场状态引擎，汇总指数、涨跌家数、成交额、情绪与行业强弱，并区分正常、备用和暂缺的数据。总顾问用它解读大盘，基金经理和工作台用它查看市场背景和业绩基准。'],
  'chives-signals': ['Chives 信号枢纽', 'tasks', '这是 Chives 的公共事件服务，记录行情变化、盯盘触发、策略信号、委托和模拟成交，并按时间提供查阅和订阅。雷达、策略引擎、经营引擎、总顾问和复盘功能都在这里交换信号。'],
  'chives-data': ['Chives 数据站', 'backup', '这是 Chives 的投研数据服务，统一提供证券行情、交易日历、财报、行业、估值和公告，并记录来源及可用时间。工作台、总顾问、雷达和基金经理的策略计算共同使用这些数据。'],
  'chives-strategy': ['Chives 策略引擎', 'capabilities', '这是 Chives 的策略计算服务，按已登记的规则扫描股票、验证条件和排序，生成观察、买入资格与退出信号。基金经理用它运营模拟组合，工作台和总顾问用它查看选股依据和回放结果。'],
};
const reasoningDescription = '这是 Chives 的主动分析服务，按市场事件、用户关注和本地资料判断哪些变化值得关注，并组织调查线索、请示或建议。总顾问用它开展主动服务，基金经理用它整理策略内复盘和改进线索。';
const fundOperationsDescription = '这是 Chives 的基金经理经营服务，按交易日调度策略、预算决策、模拟撮合、估值和复盘，并维护各自的账本。已经激活的基金经理在后台使用它，工作台用它显示账户和任务进度。';
const collaborationDescription = '这是 Chives 的 Bot 协作服务，记录跨 Bot 的咨询、委派、会议信息和回执，并交给有权限的角色继续处理。总顾问用它委托研究和管理提案，基金经理用它分享策略证据与复盘结论。';
const advisorDescription = '总顾问是 Chives 面向用户的投资助理，负责盯盘、问答、调研和执行委托，也可协助管理自选股与个人持仓。用户直接与它沟通，通讯渠道和其他 Bot 也通过它转交需要协调的请求。';
const unknownSystemDescription = '这是 Chives 后台运行环境中的系统组件。本地服务页读取它的进程状态，帮助用户判断相关功能是否可用。组件按当前安装注册给工作台或后台任务使用，具体处理范围随安装版本提供。';
const unknownEngineDescription = '这是已接入 Chives 的后台引擎，向工作台或 Bot 提供注册的计算和数据能力。本地服务页持续显示它的运行状态，供本机用户判断相关任务是否可用。具体调用范围由安装的组件决定。';

function fundDescription(bot: RuntimeSettingsDto['bots'][number]) {
  if (bot.id === 'advisor') return advisorDescription;
  return bot.id === 'wave_fund'
    ? '主升浪是专属策略基金经理，观察首板、整理突破与趋势修复，在规则确认后制定模拟计划，移出主升浪池后退出。经营引擎维护它的模拟账户，用户可在工作台追溯信号和交易依据。'
    : `这是一位专属策略的基金经理。${bot.role}经营引擎按规则管理它的独立模拟账户，用户可在工作台核对信号、持仓和交易依据。`;
}

type Trigger = 'hover' | 'focus' | 'click';
type Tip = { id: string; anchor: HTMLButtonElement; trigger: Trigger; style: CSSProperties };
type CardInteraction = {
  tip: Tip | null;
  show: (id: string, anchor: HTMLButtonElement, trigger: Trigger) => void;
  hide: (id: string, trigger?: Trigger) => void;
};

function ProcessCard({ name, description, state, icon, emblem, interaction, labelOverride, bot = false }: {
  name: string; description: string; state: string; icon?: string | undefined; emblem?: string;
  bot?: boolean; interaction: CardInteraction; labelOverride?: string | undefined;
}) {
  const id = useId();
  const tip = interaction.tip?.id === id ? interaction.tip : null;
  const label = state === 'running' ? (bot ? '工作中' : '正常')
    : state === 'inactive' ? '未激活' : state === 'error' ? '错误' : '未启动';
  return <div className="runtime-card" onPointerLeave={() => interaction.hide(id, 'hover')}>
    <button type="button" className="runtime-card__face" aria-describedby={id}
      onPointerEnter={event => {
        if (event.pointerType === 'mouse') interaction.show(id, event.currentTarget, 'hover');
      }}
      onFocus={event => interaction.show(id, event.currentTarget, 'focus')}
      onBlur={() => interaction.hide(id)}
      onClick={event => interaction.show(id, event.currentTarget, 'click')}>
      <span className="runtime-card__icon" aria-hidden="true">
        {emblem ? <BotAvatar emblem={emblem} tone="neutral" size={20}/> : <DeskIcon id={icon ?? 'kernels'}/>}
      </span>
      <span className="runtime-card__content">
        <span className="runtime-card__name">{name}</span>
        <span className={`runtime-card__state runtime-card__state--${state}`}>{labelOverride ?? label}</span>
      </span>
    </button>
    <span className="runtime-card__tooltip" role="tooltip" id={id} hidden={!tip} style={tip?.style}>{description}</span>
  </div>;
}

export function RuntimeProcesses({ runtime, error }: { runtime: RuntimeSettingsDto | null; error: string | null }) {
  const [tip, setTip] = useState<Tip | null>(null);
  const interaction: CardInteraction = {
    tip,
    show(id, anchor, trigger) {
      const box = anchor.getBoundingClientRect();
      const { innerWidth, innerHeight } = window;
      const width = Math.min(Math.max(box.width, 248), 320, innerWidth - 24);
      const left = Math.min(Math.max(box.left, 12), innerWidth - width - 12);
      const above = innerHeight - box.bottom < 150 && box.top > innerHeight - box.bottom;
      setTip(current => current?.id === id && current.trigger !== 'hover' && trigger === 'hover' ? current
        : { id, anchor, trigger, style: { width, left, ...(above ? { bottom: innerHeight - box.top } : { top: box.bottom }) } });
    },
    hide(id, trigger) {
      setTip(current => current?.id === id && (!trigger || current.trigger === trigger) ? null : current);
    },
  };

  useEffect(() => {
    if (!tip) return;
    const close = () => setTip(null);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !tip.anchor.parentElement?.contains(event.target)) close();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [tip]);

  const funds = runtime?.fundRuntime ?? [];
  const runningFunds = funds.filter(fund => fund.status === 'running');
  const guard=runtime?.fundOperations?.guard;
  const power=runtime?.fundOperations?.power;
  const guardIssue=guard==='监护待核'||guard==='日历待核'||power==='防休眠失败';
  const fundIssues = funds.filter(fund => fund.hasIssue||fund.monitor?.issue).length;
  const checkedFunds = runningFunds.filter(fund => fund.task?.outcome === 'checked' && !fund.hasIssue).length;
  const fundProcess = runtime?.fundOperations?.process;
  const fundLabel = fundProcess === 'running'
    ? guardIssue ? power==='防休眠失败'?power:guard
      : fundIssues ? `${fundIssues} 个账户待处理`
      : guard ? `${guard} · ${power==='已释放'?'防休眠已释放':power}`
      : runningFunds.length ? `已核对 ${checkedFunds}/${runningFunds.length} 个账户` : '没有运行中的账户'
    : undefined;

  return <section className="settings__section runtime-processes" aria-labelledby="settings-runtime">
    <h2 className="settings__section-title" id="settings-runtime">运行环境</h2>
    {error && <p role="alert" className="settings__status settings__status--error">{error}</p>}
    {!runtime && !error && <p role="status">正在读取进程状态…</p>}
    {runtime && <>
      <section aria-labelledby="runtime-system">
        <h3 id="runtime-system">系统进程</h3>
        <div className="runtime-processes__grid">{(runtime.systems ?? []).map(item => {
          const [icon, description] = systems[item.id] ?? ['kernels', unknownSystemDescription];
          return <ProcessCard key={item.id} name={item.name} description={description}
            state={item.process} icon={icon} interaction={interaction}/>;
        })}</div>
      </section>
      <section aria-labelledby="runtime-engines">
        <h3 id="runtime-engines">引擎进程</h3>
        <div className="runtime-processes__grid">{runtime.engines.map(item => {
          const id=item.engineId??defaultIds[item.port]??'';
          const [name, icon, description] = engines[id] ?? [String(item.port), 'kernels', unknownEngineDescription];
          const state = item.process ?? (item.healthy ? 'running' : 'not_started');
          const radar = id === 'chives-radar' ? runtime.radarQuotes : null;
          const compass = id === 'chives-compass' ? runtime.compass : null;
          const inputs = compass ? Object.values(compass.inputs) : [];
          const missing = inputs.some(value => value.state === 'stale' || value.state === 'missing');
          const fallback = inputs.some(value => value.state === 'fallback');
          const label = state !== 'running' ? undefined
            : item.readiness==='degraded'?'部分数据待核'
            : radar ? (radar.fresh === null ? '等待交易时段' : `实时行情 ${radar.fresh}/${radar.tracked}`)
              : compass ? (missing ? '部分数据待核' : fallback ? '有数据使用备用来源' : '数据齐备') : undefined;
          return <ProcessCard key={item.port} name={name} description={description+' 本机端口 '+item.port+'。'} icon={icon}
            state={state} labelOverride={label} interaction={interaction}/>;
        })}{runtime.reasoning && <ProcessCard name="Chives 启发式思考引擎" icon="models"
          description={reasoningDescription} state={runtime.reasoning.process} interaction={interaction}/>}
          {runtime.fundOperations && <ProcessCard name="Chives 经营引擎" description={guard?
            `${guard} · ${power}。交易监护按策略核对行情和判断时间，异常请查看通知。防空闲休眠无法阻止合盖休眠。${fundOperationsDescription}`:fundOperationsDescription}
            state={fundProcess === 'running' && (fundIssues||guardIssue) ? 'degraded' : runtime.fundOperations.process}
            labelOverride={fundLabel} interaction={interaction}/>}
          {runtime.historyEngine && <ProcessCard name="Chives 历史撮合引擎" icon="history"
            state={!runtime.historyEngine.installed?'error':'standby'}
            labelOverride={!runtime.historyEngine.installed?'组件待检查':runtime.historyEngine.through?'按需调用 · 策略研究':'首次使用时同步'}
            description={`标准模式用首五分钟均价估算，严格模式只认盘口。缺对应数据时不成交。${runtime.historyEngine.through?'本机公共索引截至 '+runtime.historyEngine.through+'。':'公共索引待同步。'}已缓存 ${runtime.historyEngine.bars} 个五分钟月包，使用前校验摘要。本机有 ${runtime.historyEngine.books} 个开盘日期目录，逐笔覆盖待核。开盘风险包${runtime.historyEngine.riskCached?'已校验':'尚无已校验缓存'}，公共分红包${runtime.historyEngine.distributionsCached?'已校验':'尚无已校验缓存'}。压力测试按单边滑点 / 成交量上限分档。
${runtime.historyEngine.profiles.join('，')}。创建前逐日核对决策和账目。`}
            interaction={interaction}/>}
          {runtime.collaboration && <ProcessCard name="Chives 协作引擎" icon="tasks"
            description={collaborationDescription} state={runtime.collaboration.process} interaction={interaction}/>}</div>
      </section>
      <section aria-labelledby="runtime-bots">
        <h3 id="runtime-bots">Bot运行状态</h3>
        <div className="runtime-processes__grid runtime-processes__bots">{runtime.bots.map(bot => {
          const fund = funds.find(row => row.id === bot.id);
          const state = fund?.status === 'error' ? 'error' : fund?.hasIssue||fund?.monitor?.issue ? 'degraded'
            : fund?.status === 'running' ? 'running' : fund ? 'inactive' : bot.process;
          const label = fund?.monitor?.issue ? fund.monitor.label : fund?.hasIssue ? fund.note :
            fund?.monitor ? fund.monitor.label : fund?.status === 'running'
            ? fund.task ? (fund.note || '经营中') : '等待后台检查'
            : fund?.status === 'paused' ? '已暂停' : fund?.status === 'archived' ? '已归档' : undefined;
          return <ProcessCard key={bot.id} name={bot.name} description={fundDescription(bot)}
            state={state} emblem={bot.emblem} labelOverride={label} interaction={interaction} bot/>;
        })}</div>
      </section>
    </>}
  </section>;
}
