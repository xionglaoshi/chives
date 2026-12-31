import {ideasEnabled} from '../appPath';
import {IdeaWatches} from "./IdeaWatches";
import { useEffect, useRef, useState } from 'react';
import type { ManagedTaskDto } from '@chives/server/protocol';
import { fetchManagedTasks, changeManagedTask } from '../api/client';
import { BotAvatar } from '../brand/BotAvatar';
import {TaskLogs} from './TaskLogs';
import './TaskManagement.css';

const fixed=(task:ManagedTaskDto)=>task.kind==='archive'||task.kind==='advisor-service'&&task.id==='suggestions';
const groups=['总顾问常驻任务','其他定时任务','每周策略复盘','盯盘任务'] as const;
function group(task:ManagedTaskDto){
  if(fixed(task))return groups[0];
  if(task.kind==='fund-review')return groups[2];
  if(task.kind==='watch'||task.kind==='technical')return groups[3];
  return groups[1];
}

type Condition = Record<string, unknown>;
type WatchTask = Extract<ManagedTaskDto, { kind: 'watch' }>;
type RoutineTask = Extract<ManagedTaskDto, { kind: 'routine' }>;

const stockTypes = {
  price_cross: '触及价格', price_in_range: '价格区间', pct_change: '涨跌幅',
  open_pct: '开盘涨跌幅', volume_ratio: '量比',
};
const marketTypes = { index_pct: '指数涨跌幅', regime: '大盘强弱' };
const indexes = {
  '000001.SH': '上证指数', '399001.SZ': '深证成指', '399006.SZ': '创业板指',
  '000985.SH': '中证全指', '000852.SH': '中证1000', '000688.SH': '科创50',
};
const regimes = { strong: '强势', neutral: '中性', weak: '弱势' };
const defaults: Record<string, Condition> = {
  price_cross: { direction: 'down', level: 1 }, price_in_range: { lo: 1, hi: 2 },
  pct_change: { direction: 'down', threshold_pct: 1 }, open_pct: { op: '<=', value: 0 },
  volume_ratio: { op: '>=', value: 1 }, index_pct: { code: '000985.SH', op: '<=', value: 0 },
  regime: { values: ['neutral'] },
};

function Options({ items }: { items: Record<string, string> }) {
  return <>{Object.entries(items).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</>;
}

function ConditionGroup({ name, items, change, market = false, required = false }: {
  name: string; items: Condition[]; change: (items: Condition[]) => void; market?: boolean; required?: boolean;
}) {
  const types = market ? marketTypes : stockTypes;
  return <fieldset>
    <legend>{name}</legend>
    {items.map((item, index) => {
      const type = String(item.type);
      const replace = (next: Condition) => change(items.map((entry, i) => i === index ? next : entry));
      const set = (key: string, value: unknown) => replace({ ...item, [key]: value });
      const number = (key: string, label: string) => <label>{label}
        <input required type="number" step="any" value={typeof item[key] === 'number' ? String(item[key]) : ''}
          onChange={event => set(key, event.currentTarget.value === '' ? '' : Number(event.currentTarget.value))}/>
      </label>;
      return <div className="task-editor__condition" key={index}>
        <label>条件类型<select value={type} onChange={event => {
          const next = event.currentTarget.value;
          replace({type: next, ...defaults[next]});
        }}><Options items={types}/></select></label>
        {(type === 'price_cross' || type === 'pct_change') && <>
          <label>方向<select value={String(item.direction)} onChange={event => set('direction', event.currentTarget.value)}>
            <Options items={type === 'price_cross' ? {down:'跌破',up:'站上'} : {down:'下跌',up:'上涨'}}/>
          </select></label>
          {type === 'price_cross' ? number('level', '价格（元）') : number('threshold_pct', '幅度（%）')}
        </>}
        {type === 'price_in_range' && <>{number('lo', '最低价（元）')}{number('hi', '最高价（元）')}</>}
        {type === 'index_pct' && <label>指数<select value={String(item.code)} onChange={event => set('code', event.currentTarget.value)}><Options items={indexes}/></select></label>}
        {['index_pct','open_pct','volume_ratio'].includes(type) && <>
          <label>比较<select value={String(item.op)} onChange={event => set('op', event.currentTarget.value)}>
            <Options items={{'>=':'大于或等于','<=':'小于或等于'}}/>
          </select></label>
          {number('value', type === 'volume_ratio' ? '量比' : '涨跌幅（%）')}
        </>}
        {type === 'regime' && Object.entries(regimes).map(([value, label]) => {
          const values = Array.isArray(item.values) ? item.values : [];
          return <label className="task-editor__check" key={value}><input type="checkbox" checked={values.includes(value)}
            onChange={event => set('values', event.currentTarget.checked ? [...values, value] : values.filter(entry => entry !== value))}/>{label}</label>;
        })}
        <button type="button" aria-label={`移除第 ${index + 1} 条${name}`} disabled={required && items.length === 1}
          onClick={() => change(items.filter((_, i) => i !== index))}>移除</button>
      </div>;
    })}
    {items.length < 6 && <button type="button" onClick={() => {
      const type = market ? 'index_pct' : 'price_cross';
      change([...items, { type, ...defaults[type] }]);
    }}>添加{name}</button>}
  </fieldset>;
}

function RoutineFields({ task }: { task: RoutineTask }) {
  const [mode, setMode] = useState(task.schedule.every_minutes !== undefined ? 'interval' : task.schedule.once_at ? 'once' : 'cron');
  const [cron, setCron] = useState(task.schedule.cron ?? '0 9 * * 1-5');
  const simple = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|0|1|2|3|4|5|6)$/.exec(cron);
  const time = simple ? `${simple[2]!.padStart(2,'0')}:${simple[1]!.padStart(2,'0')}` : '';
  const onceShanghai = task.schedule.once_at ? new Date(Date.parse(task.schedule.once_at) + 8 * 3600_000).toISOString().slice(0, 19) : '';
  return <>
    <label>执行时间<select name="mode" value={mode} onChange={event => setMode(event.currentTarget.value)}>
      <Options items={{ cron: '按日程', interval: '按间隔', once: '只执行一次' }}/>
    </select></label>
    {mode === 'cron' && <>
      {simple && <>
        <label>执行时刻<input type="time" required value={time} onChange={event => {
          const [hour, minute] = event.currentTarget.value.split(':');
          if (hour && minute) setCron(`${Number(minute)} ${Number(hour)} * * ${simple[3]}`);
        }}/></label>
        <label>重复日期<select value={simple[3]} onChange={event => setCron(`${simple[1]} ${simple[2]} * * ${event.currentTarget.value}`)}>
          <Options items={{'*':'每天','1-5':'工作日','1':'每周一','2':'每周二','3':'每周三','4':'每周四','5':'每周五','6':'每周六','0':'每周日'}}/>
        </select></label>
      </>}
      <details open={!simple}><summary>定时表达式</summary>
        <input aria-label="定时表达式" name="cron" required value={cron} onChange={event => setCron(event.currentTarget.value)}/>
      </details>
      <label>时区<select name="tz" defaultValue={task.schedule.tz ?? 'Asia/Shanghai'}>
        <Options items={{ 'Asia/Shanghai': '北京时间', UTC: 'UTC' }}/></select></label>
    </>}
    {mode === 'interval' && <label>间隔分钟<input name="interval" type="number" min={5} required defaultValue={task.schedule.every_minutes ?? 60}/></label>}
    {mode === 'once' && <label>执行时间（北京时间）<input type="datetime-local" step={1} required name="once" defaultValue={onceShanghai}/></label>}
    <label className="task-editor__check"><input type="checkbox" role="switch" defaultChecked={task.tradingDaysOnly} name="trading"/>仅交易日执行</label>
    <label>任务指令<textarea name="prompt" rows={5} maxLength={4000} required defaultValue={task.prompt}/></label>
  </>;
}

function readRoutine(form: FormData): Record<string, unknown> {
  const mode = form.get('mode');
  const schedule = mode === 'interval' ? { every_minutes: Number(form.get('interval')) }
    : mode === 'once' ? { once_at: `${form.get('once')}+08:00` } : { cron: form.get('cron'), tz: form.get('tz') };
  return { title: form.get('title'), schedule, tradingDaysOnly: form.has('trading'), prompt: form.get('prompt') };
}

function WatchFields({ task, rules, setRules }: { task: WatchTask; rules: WatchTask['rules']; setRules: (rules: WatchTask['rules']) => void }) {
  return <>
    <label>证券代码<input name="code" defaultValue={task.code} required/></label>
    <ConditionGroup name="触发条件" items={rules.when} change={when => setRules({...rules, when})} required/>
    <label>触发方式<select value={rules.match} onChange={event => setRules({...rules, match:event.currentTarget.value === 'all' ? 'all' : 'any'})}>
      <Options items={{ any: '任一触发条件满足', all: '所有触发条件满足' }}/>
    </select></label>
    <ConditionGroup name="大盘前置条件" items={rules.market} change={market => setRules({...rules, market})} market/>
    <ConditionGroup name="放弃条件" items={rules.giveUp} change={giveUp => setRules({...rules, giveUp})}/>
    <label>重新设置有效期（天）<input name="expires" type="number" min={1} max={30} placeholder="留空保留原到期时间"/></label>
    <label className="task-editor__check"><input type="checkbox" role="switch" name="repeat" defaultChecked={task.repeat}/>允许重复触发</label>
    <label>备注<textarea name="note" rows={2} maxLength={200} defaultValue={task.note}/></label>
  </>;
}

function TaskEditor({ task, close, save, busy, error }: {
  task: ManagedTaskDto; close: () => void; save: (patch?: Record<string, unknown>) => void; busy: boolean; error: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rules, setRules] = useState<WatchTask['rules']>(task.kind === 'watch'
    ? task.rules : { when: [], giveUp: [], market: [], match: 'any' });
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close(); }, []);
  if(task.kind==='archive'||task.kind==='advisor-service'&&fixed(task))return <dialog ref={dialog} className="task-editor" aria-labelledby="archive-title" onCancel={close}>
    <header><h3 id="archive-title">{task.botName} · {task.title}</h3><p>{task.conditionText}</p></header>
    <div className="task-editor__fields">
      {task.kind==='archive'?<>
        <p>按日整理对话和已获授权的行为记录，核对记忆与客户属性。离线日期依次补齐。</p>
        <p>已整理至 {task.through??'尚无完成记录'} · {task.state}</p><p>{task.estimateState}</p>
      </>:<>
        <p>交易日 09:00 起汇报大盘关注点和各基金的买卖计划。10、11、13、14 点研究请示及建议，审核通过才发送。</p>
        <p>基金模拟成交后逐笔通知。15:10 起汇总大盘、各基金交易、净值及盈亏，未结算时等到 15:30，补齐后再报。</p>
        <p>{task.state}</p>
      </>}
      <p>常驻任务，不能关闭、修改或删除。资料访问、模型和提醒仍遵循相应权限。</p>
    </div><footer><button type="button" onClick={close}>关闭</button></footer>
  </dialog>;
  return <dialog ref={dialog} className="task-editor" aria-labelledby="task-editor-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const expires = form.get('expires');
      save(task.kind === 'routine' ? readRoutine(form) : task.kind==='fund-review'?{title:form.get('title'),weekday:Number(form.get('weekday'))}:task.kind==='advisor-service'?{title:form.get('title'),weekdaysOnly:form.has('weekdaysOnly')}:task.kind==='technical' ? {title:form.get('title')} : {
        label: form.get('title'), code: form.get('code'), ...rules, repeat: form.has('repeat'), note: form.get('note'),
        ...(expires ? { expiresInDays: Number(expires) } : {}),
      });
    }}>
      <header><h3 id="task-editor-title">编辑任务</h3><p>{task.botName}：{task.title}</p></header>
      <div className="task-editor__fields">
        <label>任务名称<input name="title" required defaultValue={task.title} maxLength={task.kind === 'routine' ? 60 : 40}/></label>
        {task.kind === 'routine' ? <RoutineFields task={task}/> : task.kind==='fund-review'?<section>
          <label>模拟交易复盘日<select name="weekday" defaultValue={task.weekday}>
            {['到期后的首个交易日','周一','周二','周三','周四','周五'].map((day,i)=><option key={day} value={i}>{day}</option>)}
          </select></label><p>每隔 7 天，交易日 15:10 至 21:00 检查。至少需要 5 个有效结算日及持仓、成交或错失记录。证据不足时保留原规则。模型调用受自动运行和额度限制。</p>
        </section>:task.kind==='advisor-service'?<section><p>{task.conditionText.split(' · 仅周一')[0]}</p>
          <label><input type="checkbox" name="weekdaysOnly" defaultChecked={task.weekdaysOnly}/>仅周一至周五运行</label></section>: task.kind==='technical' ? <section>
          <p>{task.code} · {task.sources.join('、')}</p><p>{task.conditionText} · {task.state}</p>
          <p>比较均线、成交量、动量与趋势指标，有新信号时在总顾问会话汇报。</p><p>{task.pending}</p>
        </section> : <WatchFields task={task} rules={rules} setRules={setRules}/>}
        {error && <p role="alert">{error}</p>}
        {confirmDelete && <p role="alert">确定删除「{task.title}」？</p>}
      </div>
      <footer>
        <button type="button" className="task-editor__delete" disabled={busy} onClick={() => confirmDelete ? save() : setConfirmDelete(true)}>
          {confirmDelete ? '确认删除' : '删除任务'}
        </button>
        <button type="button" disabled={busy} onClick={confirmDelete ? () => setConfirmDelete(false) : close}>取消</button>
        {!confirmDelete && <button type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>}
      </footer>
    </form>
  </dialog>;
}

function taskCondition(task:ManagedTaskDto) {
  return task.kind === 'routine' ? task.scheduleText + (task.tradingDaysOnly ? ' · 仅交易日' : '')
        : task.kind==='archive' || task.kind==='fund-review' || task.kind==='advisor-service' ? task.conditionText : task.kind==='technical' ? [task.code,task.sources.join('、'),task.conditionText,task.enabled?task.state:'已暂停'].join(' · ')
        : [task.conditionText, task.giveUpText, task.repeat ? '可重复触发' : '仅触发一次'].filter(Boolean).join(' · ');
}

export function TaskManagement({onSaved}: {onSaved?: () => void} = {}) {
  const focusedBot = new URLSearchParams(window.location.hash.split('?')[1]).get('bot');
  const firstHighlighted = useRef<HTMLLIElement>(null);
  const [rows, setRows] = useState<ManagedTaskDto[] | null>(null);
  const [logging,log]=useState<ManagedTaskDto|null>(null);
  const [expanded,expand]=useState<Record<string,boolean>>({});
  const [overrides,setOverrides]=useState<Record<string,boolean>>({});
  const [editing, setEditing] = useState<ManagedTaskDto | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void fetchManagedTasks(controller.signal).then(setRows).catch(error => {
      if (!controller.signal.aborted) setError(String(error.message));
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!rows) return;
    const params = new URLSearchParams(window.location.hash.split('?')[1]);
    const id = params.get('task');
    if (!id) return;
    const target = rows.find(task => task.id === id && task.kind === params.get('kind'));
    if (target) setEditing(target);
    else setError('这条任务已结束或不存在。');
    if (params.has('task')) window.history.replaceState(null, '', '#/settings?tab=tasks');
  }, [rows]);

  const [query,search]=useState('');
  const [filter,select]=useState<'all'|'on'|'off'>('all');
  const term=query.trim().toLowerCase();
  useEffect(()=>setOverrides({}),[term,filter,focusedBot]);
  const found=(rows??[]).filter(task=>!term||
    [group(task),task.botName,task.title,taskCondition(task)].join(' ').toLowerCase().includes(term));
  const countOn=found.filter(task=>task.enabled).length;
  const filtered=filter==='all'?found:found.filter(task=>task.enabled===(filter==='on'));
  const sections=groups.map(name=>({name,tasks:filtered.filter(t=>group(t)===name)}));
  const firstMatch = focusedBot ? sections.flatMap(s=>s.tasks).find(task => task.botId === focusedBot) : undefined;
  useEffect(() => {
    if (firstMatch) firstHighlighted.current?.scrollIntoView({ block: 'nearest' });
  }, [firstMatch?.id, focusedBot]);

  async function change(task: ManagedTaskDto, patch?: Record<string, unknown>) {
    setPending(true); setError('');
    try {
      await changeManagedTask(task, patch);
      if (patch) onSaved?.();
      setEditing(null);
      setRows(await fetchManagedTasks());
    } catch (error) { setError(error instanceof Error ? error.message : '任务保存失败。'); }
    finally { setPending(false); }
  }

  return <div className="routine-manager">
    {!editing && error && <p role="alert">{error} <button disabled={pending} onClick={() => {
      setError(''); void fetchManagedTasks().then(setRows).catch(error => setError(String(error.message)));
    }}>重试读取</button></p>}
    {!rows && !error && <p role="status">正在读取任务…</p>}
    {focusedBot && rows && <p className="routine-manager__highlight-note" role="status">
      {firstMatch ? `已高亮${firstMatch.botName}的任务` : term||filter!=='all'?'筛选中没有该 Bot 的任务':'该 Bot 暂无任务'}
      {' · '}<a href="#/settings?tab=tasks">清除定位</a>
    </p>}
    {!!rows?.length&&<div className="routine-filters">
      <input type="search" aria-label="搜索任务" placeholder="搜索 Bot、任务或触发条件" value={query} onChange={e=>search(e.target.value)}/>
      <div role="group" aria-label="任务开关状态">
        {([['all','全部',found.length],['on','已开启',countOn],['off','已关闭',found.length-countOn]] as const)
          .map(([key,label,count])=><button type="button" key={key} aria-pressed={filter===key} onClick={()=>select(key)}>
            {label} <span>{count}</span>
          </button>)}
      </div>
    </div>}
    {ideasEnabled&&<IdeaWatches/>}
    {rows && (filtered.length ? sections.map(({name,tasks})=>{
      if(!tasks.length)return null;
      const focus=tasks.some(t=>t.botId===focusedBot);
      const temporary=!!term||filter!=='all'||focus;
      const open=temporary?(overrides[name]??true):(expanded[name]??(name===groups[0]||name===groups[1]));
      return <section className="routine-manager__group" key={name}>
        <button type="button" className="routine-manager__heading" aria-expanded={open}
          onClick={()=>(temporary?setOverrides:expand)(old=>({...old,[name]:!open}))}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d={open?'m3 6 5 5 5-5':'m6 3 5 5-5 5'}/>
          </svg>{name} <span>{tasks.length}</span>
        </button>
        {open&&<ul aria-label={name} className="routine-manager__list">{tasks.map(task => {
      const title = `${task.botName}：${task.title}`;
      const condition = taskCondition(task);
      return <li key={`${task.kind}:${task.id}`}
        className={task.botId === focusedBot ? 'routine-manager__highlighted' : undefined}
        ref={task === firstMatch ? firstHighlighted : undefined}>
        <BotAvatar emblem={task.botAvatar?.emblem ?? 'crown'} tone={task.botAvatar?.tone ?? 'gold'} name={task.botName} size={23}/>
        <div className="routine-manager__task"><strong>{title}</strong>
          <div className="routine-manager__meta">{condition}{!task.canEnable && ' · Bot 未在岗'}</div></div>
        <div className="routine-manager__controls">
          <input type="checkbox" role="switch" aria-label={`启用 ${title}`} checked={task.enabled}
            title={fixed(task) ? '出厂任务，始终启用' : !task.canEnable && !task.enabled ? '请先聘用对应 Bot' : undefined}
            disabled={pending || fixed(task) || (!task.canEnable && !task.enabled)} onChange={event => void change(task, {enabled:event.currentTarget.checked})}/>
          <button type="button" className="routine-manager__edit" aria-label={fixed(task)?'查看 '+title:'编辑 '+title} title={fixed(task)?'查看任务':'编辑任务'}
            disabled={pending} onClick={() => {setError('');setEditing(task);}}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">{fixed(task)?<><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v2"/></>:<path d="m5 15-1 5 5-1L20 8l-4-4L5 15Zm9-9 4 4"/>}</svg>
          </button>
          <button type="button" className="routine-manager__edit routine-manager__log" aria-label={'查看日志 '+title}
            title="查看执行日志" onClick={()=>log(task)}>日志</button>
        </div>
      </li>;
    })}</ul>}</section>;}) : rows.length?<p role="status">没有匹配的任务。 <button type="button" onClick={()=>{search('');select('all');}}>清空筛选</button></p>:<p>还没有任务。</p>)}
    {logging&&<TaskLogs title={logging.botName+' · '+logging.title} task={logging} close={()=>log(null)}/>}
    {editing && <TaskEditor key={`${editing.kind}:${editing.id}`} task={editing} busy={pending} error={error}
      close={() => {setEditing(null);setError('');}} save={patch => void change(editing, patch)}/>}
  </div>;
}
