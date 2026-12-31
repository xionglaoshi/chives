import type {EngineHealthDto,FundRuntimeStatus,RuntimeBotDto,RuntimeSchedule,RuntimeSettingsDto} from '@chives/server/protocol';
import {catalog,type Responsibility} from './runtimeCatalog';

export type Runtime=RuntimeSettingsDto;
export type Level='good'|'idle'|'unknown'|'warn'|'bad';
type Evidence={state:string;proof:string;level:Level};
export type Service=Responsibility&Evidence&{job?:RuntimeSchedule;port?:number;diagnosis?:string};
const result=(state:string,proof:string,level:Level='idle'):Evidence=>({state,proof,level});
const missing=(proof='尚未收到这项工作的独立回执。')=>result('尚未核验',proof,'unknown');
export const stages=[['08:50','盘前'],['09:30','上午'],['11:31','午休'],['12:55','午后准备'],['13:00','下午'],['15:00','收盘核对'],['15:05','休市']] as const;
export function stamp(at?:number|string|null){
  const date=typeof at==='string'?Date.parse(at):at;
  return date&&Number.isFinite(date)?new Date(date+28800000).toISOString().slice(0,19).replace('T',' '):'';
}
export const hm=(at?:number|string|null)=>stamp(at).slice(11,16);
export function nextStage(r:Runtime){
  const s=r.snapshot;
  if(!s||r.fundOperations?.guard==='日历待核')return '等待交易日历';
  const step=s.sessionDay&&stages.find(([at])=>at>hm(s.at));
  return step?step[0]+' 进入'+step[1]:s.nextDay?s.nextDay+' 08:50 盘前':'下个交易日待核';
}
export function session(b:RuntimeBotDto){
  if(b.process==='inactive')return '未启用';
  if(b.process==='error')return '异常';
  return b.activity?({idle:'空闲',working:'工作中',starting:'启动中',awaiting_approval:'等待审批',error:'异常'})[b.activity]
    :b.process==='running'?'工作中':'待核';
}
export const account=(f:FundRuntimeStatus)=>({running:'经营中',paused:'已暂停',archived:'已归档',error:'账本异常',new:'待初始化'} as Record<string,string>)[f.status]??'未运行';
export const issue=(f:FundRuntimeStatus)=>f.status==='error'||f.hasIssue||f.monitor?.issue||f.task?.outcome==='failed';
export function marketReceipt(r:Runtime,id:string){
  const row=r.marketSync?.bots.find(x=>x.bot===id);
  return row?'本机 '+row.seq+' · 已确认 '+row.ack+(row.ack!==row.seq?' · 待核':''):r.marketSync?'暂无上报记录':'暂无回执';
}
function engineEvidence(e:EngineHealthDto,r:Runtime):Evidence{
  if(!e.healthy)return result('无响应','请检查本机引擎和系统健康巡检记录。','bad');
  const q=r.radarQuotes,c=r.compass;
  if(e.engineId==='chives-radar'&&q?.fresh!=null){
    const gap=q.fresh<q.tracked||e.readiness==='degraded';
    return result(gap?'行情待核':'有报价回执','有效报价 '+q.fresh+'/'+q.tracked+' · '+q.at,gap?'warn':'good');
  }
  if(e.engineId==='chives-compass'&&c){
    const names:Record<string,string>={indexes:'指数',breadth:'涨跌家数',sentiment:'市场情绪',activity:'活跃度',style:'风格',industry:'行业',benchmark:'比较基准'};
    const gaps=Object.entries(c.inputs).flatMap(([id,i])=>i.state==='ready'?[]:[(names[id]??id)+({stale:'过期',missing:'缺失',fallback:'使用备用来源'})[i.state]]);
    if(gaps.length)return result('资料待核',gaps.join('，')+'。','warn');
  }
  if(e.readiness==='degraded')return result('资料待核',e.detail?.match(/\d{4}-\d\d-\d\d 历史日线不足[^·]*/)?.[0]??'引擎可响应，部分资料未就绪。查看诊断了解缺项。','warn');
  if(e.readiness==='standby')return result('待命','服务可响应，等待适用时段。');
  return result('可响应',e.engineId==='chives-signals'?e.detail??'等待事件':'本次本机健康检查已响应。','good');
}
export function timerEvidence(j:RuntimeSchedule,at:number):Evidence{
  if(!j.enabled)return result('未启用','本次启动未开启该计时器。');
  if(j.process==='error')return result('检查失败',(stamp(j.failedAt)||'上次')+' 检查未完成，'+(j.pid?'等待下次调度。':'等待重启。'),'bad');
  if(j.busySince)return result('执行中',stamp(j.busySince)+' 启动本次检查，结束后安排下一次。','good');
  if(j.nextAt&&at-j.nextAt>15000)return result('调度延迟','原定 '+stamp(j.nextAt)+' 检查，尚未收到开始记录。','warn');
  if(j.process!=='running')return result('启动中','等待调度进程就绪。');
  return j.completedAt?result('运行中','最近检查 '+stamp(j.completedAt)+'。','good'):result('等待首次检查','计时器已就绪，等待第一次检查完成。');
}
function workbench(active:FundRuntimeStatus[],kind:'daily'|'event'|'ledger',s:Runtime['snapshot']):Evidence{
  if(!active.length)return result('待命','没有运行中的基金账户。');
  if(kind==='daily'&&s&&!s.dailyEnabled)return result('未启动','未启用每日资料检查。','warn');
  const checks=active.map(f=>f.workbench);
  const errors=checks.flatMap(w=>w?[kind==='daily'?w.dailyIssue:kind==='event'?w.eventIssue:w.issue]:[]).filter(Boolean);
  if(errors.length)return result(errors.length+' 户待核',errors[0]!,'warn');
  if(checks.some(w=>!w))return missing('等待 '+checks.filter(w=>!w).length+' 个账户提交工作台核对结果。');
  if(kind==='daily'){
    if(checks.some(w=>w?.preparing))return result('整理中','正在整理本机工作台资料。');
    const target=s?.settlement;
    const ok=checks.filter(w=>target&&w?.checkedThrough===target&&w.daily.includes('已核对')).length;
    if(ok===active.length)return result('已核对',ok+' 个账户已核对至 '+target+'。','good');
    return result('等待资料',ok+'/'+active.length+' 个账户已核对'+(target?'至 '+target:'')+'。');
  }
  if(checks.some(w=>!w?.current))return result('等待复核','账户或核对时段已变化，详情保留上次结果。');
  const times=checks.map(w=>(kind==='event'?w!.events:w!.live).slice(0,16)).sort();
  return result('已核对',active.length+' 个账户已核对，最近一次 '+times.at(-1)+'。','good');
}
function extra(id:string,r:Runtime,active:FundRuntimeStatus[],tick?:Evidence):Evidence{
  const s=r.snapshot,g=r.fundOperations,h=r.historyEngine,m=r.marketSync;
  const phase=g?.guard,rest=phase==='午休'||phase==='休市';
  const bad=active.filter(issue);
  if(tick?.level==='bad'||tick?.level==='warn')return tick;
  switch(id){
    case 'core':return result('可访问','本机工作台已响应'+(s?' · '+s.version:''),'good');
    case 'launcher':return s?.supervised?result('已接入','已接入启动器'+(s.guardAt?'，最近监护回执 '+stamp(s.guardAt):'')+'。','good'):missing('未收到启动器接入信息。');
    case 'host':return r.harness.connected?result('已配置',r.harness.name+' 已配置或有活动进程，模型调用结果以任务记录为准。','good'):result('等待连接',r.harness.name+' 尚未连接。');
    case 'entry':return !s?missing():!s.entries.total?result('按配置启用','尚未配置公网入口。通讯频道单独管理。'):
      result(s.entries.failed?'有入口异常':'已配置','公网入口 '+s.entries.ready+'/'+s.entries.total+' 就绪。通讯频道请单独查看。',s.entries.failed?'warn':'idle');
    case 'l2':return missing('外部档案按需读取，尚无独立读取回执。');
    case 'clock':case 'guard':{
      if(s&&!s.guardEnabled)return result('未启用','本次启动未接入独立交易监护。',active.length?'warn':'idle');
      if(!phase||phase==='监护待核'||phase==='日历待核'||g?.power==='防休眠失败')return result('监护待核',[phase,g?.power].filter(Boolean).join(' · ')||'等待监护回执。',active.length?'warn':'unknown');
      if(id==='clock')return result(rest?phase+'待命':'监护中',phase+' · '+(g?.power==='已释放'?'防空闲休眠已释放':g?.power??'防休眠待核')+'。'+nextStage(r)+'。',rest?'idle':'good');
      if(s?.guardProblems?.length)return result('监护异常',s.guardProblems.join('。'),'bad');
      if(bad.length)return result(bad.length+' 户待处理',bad[0]!.monitor?.issue?bad[0]!.monitor!.label:bad[0]!.note||'查看账户判断记录。','bad');
      if(!active.length)return result('待命','没有运行中的基金账户。');
      if(rest){
        const times=active.map(f=>hm(f.observed)).filter(Boolean).sort();
        return result(phase+'待命',(times.length?'最近判断 '+[...new Set(times)].join('、')+'。':'')+nextStage(r)+'。');
      }
      const checked=active.filter(f=>f.monitor).length;
      return result(checked===active.length?'监护中':'等待回执',checked+'/'+active.length+' 个运行账户有监护记录。',checked===active.length?'good':'unknown');
    }
    case 'ledger':case 'event':case 'daily':return workbench(active,id,s);
    case 'minute':{
      const funds=active.filter(f=>f.minute);
      if(funds.length&&s&&!rest&&(!s.lastMinuteCheck||s.at-s.lastMinuteCheck>15000))return result('时钟待核','尚无近期分钟时钟检查记录。','warn');
      return funds.length?result(rest?'等待交易时段':'按分钟检查',funds.length+' 个账户使用分钟策略。最近时钟检查 '+(stamp(s?.lastMinuteCheck)||'待核')+'。'):result('按需启用','暂无运行中的分钟策略。');
    }
    case 'history':return !h?missing():!h.installed?result('组件待检查','历史撮合组件未安装。','warn'):result('按需调用',
      (h.through?'本机公共索引截至 '+h.through:'公共索引待同步')+'。已缓存 '+h.bars+' 个五分钟月包，'+h.books+' 个开盘日期目录，逐笔覆盖待核。开盘风险包'+(h.riskCached?'已校验':'尚无已校验缓存')+'，公共分红包'+(h.distributionsCached?'已校验':'尚无已校验缓存')+'。'+h.profiles.join('，'));
    case 'operations':if(g?.process==='error')return result('调度异常','请查看经营服务的检查记录。','bad');
      if(tick)return {...tick,proof:active.length+' 个基金账户经营中。'+tick.proof};break;
    case 'lab':return s?.lab?result('按条件执行','交易期间避让。各基金复盘结果见 Bot 详情。'):result('未启用','本次启动未启用迭代检查。');
    case 'boards':if(s?.boards){
      const b=s.boards;
      const state=({idle:'等待刷新',running:'刷新中',ready:'刷新完成',error:'刷新失败',partial:'部分缺失'} as Record<string,string>)[b.state]??'待核';
      return result(state,(b.finishedAt?'最近结束 '+stamp(b.finishedAt)+'。':'尚无刷新完成记录。')+(b.missing?b.missing+' 份榜单缺失。':'')+'交易日收盘后检查。',b.state==='error'||b.state==='partial'?'warn':b.state==='ready'?'good':'idle');
    }break;
    case 'estimate':if(s?.estimates){
      const e=s.estimates;
      return !e.day?result('暂无自动记录','收盘后按权限和测算条件入队。'):result(e.error?'有失败项':e.queued||e.working?'测算中':'有测算回执',
        e.day+' · 完成 '+e.done+' 项，运行 '+e.working+' 项，排队 '+e.queued+' 项，失败 '+e.error+' 项。',e.error?'warn':'idle');
    }break;
    case 'surge':if(s&&!s.surge)return result('策略未启用','计时器仅检查启用条件。');break;
    case 'corp':return s?.corp?result(s.corp.ready?'已核对':'资料待核',stamp(s.corp.at)+' 公司行动公告 '+s.corp.verified+'/'+s.corp.expected+' 只。',s.corp.ready?'good':'warn'):result('按需检查','本次启动尚无公司行动核对结果。');
    case 'reason':if(s)return result(s.advice.failed?'分析异常':s.advice.enabled?'主动分析已开':'建议已暂停','今日已提交 '+s.advice.sent+' 条建议，研究中 '+s.advice.researching+' 条，待提交 '+s.advice.queued+' 条。'+(!s.advice.enabled?'整点建议等待授权，经营汇报单独执行。':''),s.advice.failed?'warn':s.advice.enabled?'good':'idle');break;
    case 'reports':return !s?missing():result(s.reports.pending?'等待补报':s.reports.close?'盘后已报':s.reports.open?'盘前已报':'等待回执',!s.sessionDay?'今天不在交易日表内。':'今日盘前'+(s.reports.open?'已发送':'暂无记录')+'，盘后'+(s.reports.close?'已发送':'暂无记录')+'。成交按事件通知。');
    case 'archive':return !s?missing():!s.archive?result('未启用','当前总顾问未配置档案整理。'):result(s.archive.state==='已完成，等待下一日'?'已完成':s.archive.state,'已整理至 '+(s.archive.through??'暂无日期')+'。',/失败|异常|错误/.test(s.archive.state)?'warn':s.archive.state.includes('已完成')?'good':'idle');
    case 'push':if(s)return result(({caught_up:'订阅已追平',pending:'待推进',not_started:'等待订阅',unavailable:'读取失败'})[s.delivery],'模拟成交订阅进度由信号枢纽提供，具体送达情况请查看通知。',s.delivery==='unavailable'?'warn':s.delivery==='caught_up'?'good':'idle');break;
    case 'alerts':if(s)return result(s.bridge==='error'?'规则读取失败':'按条件盯盘','技术监测 '+s.watches.total+' 项，条件监测 '+s.watches.conditions+' 项。'+(s.watches.checked?'最近技术检查 '+stamp(s.watches.checked):'暂无技术检查记录。'),s.bridge==='error'?'warn':'idle');break;
    case 'collab':return r.collaboration?.process==='running'?result('运行中','已启动跨 Bot 委派，具体任务进度见任务管理。','good'):missing();
    case 'billing':return !s?missing():result(s.billing.failed?'同步失败':s.billing.busy?'同步中':s.billing.enabled?'已启用':'未启用',s.billing.checked?'最近完成 '+stamp(s.billing.checked):'暂无完成记录。',s.billing.failed?'warn':'idle');
    case 'market':return m===null?missing('无法读取本机上报队列。'):!m?result('未接入','当前运行模式未接入 Bot 市场。'):
      result(m.problem?'同步异常':m.active?'同步中':m.pending||m.bots.some(b=>b.ack!==b.seq)?'待确认':m.bots.length?'已确认':'暂无上报',
      m.bots.filter(b=>b.ack===b.seq).length+'/'+m.bots.length+' 个账户序号一致，'+m.pending+' 项待传。'+(m.problem?'请检查市场连接或上报状态。':''),m.problem?'warn':!m.pending&&m.bots.length&&m.bots.every(b=>b.seq===b.ack)?'good':'idle');
    case 'doctor':if(s?.doctor)return result('巡检异常',s.doctor,'bad');break;
    case 'update':if(tick?.state==='未启用')return result('按启动方式停用','本机 Agent 模式不启动独立版本检查。');break;
  }
  return tick??missing();
}
const defaults:Record<number,string>={18975:'chives-radar',18976:'chives-compass',18977:'chives-signals',18972:'chives-data',18979:'chives-strategy'};
export function services(r:Runtime):Service[]{
  const active=(r.fundRuntime??[]).filter(f=>f.status==='running');
  const engines=r.engines.map(e=>({...e,engineId:e.engineId??defaults[e.port]??String(e.port)}));
  const tasks=r.schedules??[];
  const uncovered=(key:string,kind:string):Responsibility=>({id:kind+key,title:key,kind,group:'待补说明',when:'触发条件待补',duty:'已注册，职责待补充。',impact:'影响范围待核。'});
  const all=[...catalog,
    ...tasks.filter(j=>!catalog.some(c=>c.timer===j.name)).map(j=>({...uncovered(j.name,'调度子进程'),timer:j.name})),
    ...engines.filter(e=>!catalog.some(c=>c.engine===e.engineId)).map(e=>({...uncovered(e.engineId,'独立引擎'),engine:e.engineId})),
    ...r.systems.filter(s=>!catalog.some(c=>s.id===c.id||s.id==='updates'&&c.id==='update')).map(s=>uncovered(s.name,'系统服务'))];
  return all.map(c=>{
    const job=tasks.find(j=>j.name===c.timer),engine=engines.find(e=>e.engineId===c.engine);
    const evidence=engine?engineEvidence(engine,r):extra(c.id,r,active,job?timerEvidence(job,r.snapshot?.at??Date.now()):undefined);
    return {...c,...evidence,...(job?{job}:{}),...(engine?{port:engine.port,...(engine.detail?{diagnosis:engine.detail}:{})}:{})};
  });
}
