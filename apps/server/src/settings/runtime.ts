/** Runtime status for the settings page: harness, bot processes and the backend services. */


import { ENGINE_NAMES } from '../status.js';
import type { BotStatus } from '../api/protocol.js';
import type { EngineHealthDto, RuntimeBotDto, RuntimeSettingsDto, ProcessHealth, SystemProcessDto } from '../api/protocol.js';
import type { BotManifest, BotRegistry } from '../bots/index.js';
import type { ChivesConfig } from '../config.js';
import type { HarnessProcessMonitor } from '../harness/process-monitor.js';
import type { SettingsService } from './service.js';

export const ENGINE_PORTS: readonly number[] = [Number(process.env.CHIVES_RADAR_PORT??18975),Number(process.env.CHIVES_COMPASS_PORT??18976),Number(process.env.CHIVES_SIGNALS_PORT??18977),Number(process.env.CHIVES_MCP_DATA_PORT??18972),Number(process.env.CHIVES_STRATEGY_PORT??18979)];
const HEALTH_TIMEOUT_MS = 1_000;

export type EngineHealthCheck = (port: number) => Promise<boolean>;
type SignalJournalHealth = {
  events: number | null;
  bridge: 'waiting' | 'ready' | 'error';
  delivery: 'not_started' | 'pending' | 'caught_up' | 'unavailable';
};

async function engineHealthDetails(port:number):Promise<EngineHealthDto> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if(!response.ok)return {port,healthy:false,process:'error'};
    const data = await response.json().catch(()=>null) as {
      ok?:boolean; status?:string; session?:string; trading_state?:string; stale?:boolean;
      last_rule_eval_ts?:string|null; config_reload_error?:string|null;
      scheduler?:{status?:string;last_success?:string;last_error?:string|null};
      sources?:Record<string,{ok?:boolean;required?:boolean;state?:string;last_error?:string;fallback_reason?:string}>;
    }|null;
    const partial=Object.entries(data?.sources??{}).flatMap(([name,source])=>
      source.ok===false&&!(source.required===false&&source.state==='idle')
        ?[name+' '+(source.last_error??'待更新')]:source.fallback_reason?[name+' '+source.fallback_reason]:[]);
    if(data?.scheduler?.last_error)partial.push(data.scheduler.last_error);
    if(data?.config_reload_error)partial.push(data.config_reload_error);
    if(data?.stale&&data.session==='open')partial.push('盘中行情已过期');
    if(data?.ok===false||data?.status==='error')partial.push('引擎健康检查报告异常');
    const closed=Boolean(data?.session&&data.session!=='open'||data?.trading_state==='closed');
    const readiness=partial.length?'degraded':closed?'standby':'ready';
    const detail=[data?.scheduler?.last_success?'上次策略计算 '+data.scheduler.last_success:'',
      data?.last_rule_eval_ts?'上次规则评估 '+data.last_rule_eval_ts:'',...partial].filter(Boolean).join(' · ')
      .replace(/(?:https?:\/\/|[A-Za-z]:[\\/]|\/(?:Users|home|private|tmp)\/)[^\s]+/gi,'[地址已隐藏]')
      .replace(/(?:bearer\s+|(?:key|token|password|secret)\s*[=:]\s*)[^\s]+/gi,'[凭据已隐藏]').slice(0,480);
    return {port,healthy:true,process:'running',readiness,...(detail?{detail}:{})};
  } catch (error) {
    const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined;
    return {port,healthy:false,process:cause?.code==='ECONNREFUSED'?'not_started':'error'};
  }
}

export async function engineProcess(port: number): Promise<ProcessHealth> {
  return (await engineHealthDetails(port)).process ?? 'error';
}

function processState(
  bot: BotManifest,
  status: BotStatus,
  monitor: HarnessProcessMonitor,
): RuntimeBotDto['process'] {
  if (status === 'working' || status === 'starting' || status === 'awaiting_approval') {
    return 'running';
  }
  return status === 'error' || monitor.state(bot.id) === 'error' ? 'error' : 'not_started';
}

export interface RuntimeInput {
  config: ChivesConfig;
  registry: BotRegistry;
  status: (botId: string) => BotStatus;
  monitor: HarnessProcessMonitor;
  settings: SettingsService;
  engineHealth?: EngineHealthCheck;
  systems?: SystemProcessDto[];
  signalJournal?: SignalJournalHealth;
}

export async function readRuntime(input: RuntimeInput): Promise<RuntimeSettingsDto> {
  const engines: EngineHealthDto[] = await Promise.all(ENGINE_PORTS.map(async port => {
    if(!input.engineHealth)return engineHealthDetails(port);
    const process=await input.engineHealth(port)?'running':'not_started';
    return {port,healthy:process==='running',process};
  }));
  for(const engine of engines){
    const id=ENGINE_NAMES[engine.port];
    if(id)engine.engineId=id;
  }
  const signalEngine=engines.find(engine=>engine.engineId==='chives-signals');
  const journal=input.signalJournal;
  if(signalEngine&&journal){
    const bridge={waiting:'条件桥接待检查',ready:'条件桥接可读',error:'条件桥接读取失败'}[journal.bridge];
    const delivery={not_started:'成交订阅待检查',pending:'成交订阅待推进',caught_up:'成交订阅已追平',unavailable:'成交订阅读取失败'}[journal.delivery];
    signalEngine.detail=[signalEngine.detail,journal.events===null?'共享事件档案读取失败':`共享事件 ${journal.events} 条`,
      bridge,delivery].filter(Boolean).join(' · ');
    if(signalEngine.healthy&&(journal.events===null||journal.bridge==='error'))signalEngine.readiness='degraded';
  }
  const bots = input.registry.list().map(bot=>{
    const activity=input.registry.isHired(bot.id)?input.status(bot.id):undefined;
    return {
    id: bot.id,
    name: bot.name,
    role: bot.role,
    ...(activity?{activity}:{}),
    emblem: bot.avatar.emblem,
    process: activity ? processState(bot, activity, input.monitor) : 'inactive' as const,
    };
  });
  return {
    harness: {
      name: input.config.harness === 'host' ? '本机 Agent' : '测试驱动',
      version: null,
      connected: input.settings.modelRouteConfigured || input.monitor.anyRunning(),
    },
    systems: input.systems ?? [],
    bots,
    engines,
  };
}
