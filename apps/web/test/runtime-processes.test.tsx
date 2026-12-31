import {fireEvent,render,screen,within} from '@testing-library/react';
import {beforeAll,expect,it} from 'vitest';
import {RuntimeProcesses} from '../src/components/RuntimeProcesses';
import {services,nextStage,session,timerEvidence,type Runtime} from '../src/components/runtimeStatus';
import {catalog} from '../src/components/runtimeCatalog';
beforeAll(()=>{
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value(this:HTMLDialogElement){this.open=true;}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value(this:HTMLDialogElement){this.open=false;}});
});
const runtime:Runtime={
  harness:{name:'Chives',version:null,connected:true},systems:[],
  engines:[{engineId:'chives-radar',port:51034,healthy:true,readiness:'degraded'}],
  bots:[{id:'advisor',name:'总顾问',role:'研究',emblem:'wave',process:'not_started',activity:'idle'},
    {id:'fund',name:'风向标',role:'行业选择',emblem:'wave',process:'not_started',activity:'idle'}],
  fundOperations:{process:'running',description:'',guard:'午休',power:'已释放'},
  fundRuntime:[{id:'fund',status:'running',note:'',hasIssue:false,task:null,pending:0,date:null,monitor:{issue:false,label:'午休 · 上次核对 11:30'}}],
  historyEngine:{installed:true,riskCached:true,distributionsCached:false,through:'2026-12-18',bars:3,books:9,profiles:['标准 0.05% / 1%']},
  marketSync:{active:false,pending:0,problem:false,bots:[{bot:'fund',seq:4,ack:3}]},
};
const click=(name:string|RegExp)=>fireEvent.click(screen.getByRole('button',{name}));
it('keeps filter and explanation in place across polling and connection failure',()=>{
  const view=render(<RuntimeProcesses runtime={runtime} error={null}/>);
  click('组件分工');const search=screen.getByRole('searchbox');
  fireEvent.change(search,{target:{value:'雷达'}});click(/Chives 雷达/);
  const panel=screen.getByRole('dialog');
  expect(panel.textContent).toContain('51034');
  view.rerender(<RuntimeProcesses runtime={{...runtime}} error="offline"/>);
  expect(panel.textContent).toContain('上次快照');
  fireEvent.click(within(panel).getByRole('button',{name:/关闭/}));
  expect((search as HTMLInputElement).value).toBe('雷达');
  fireEvent.change(search,{target:{value:'时间监护'}});click(/交易时段与防休眠/);
  expect(screen.getByRole('dialog').textContent).toContain('合盖');
});
it('keeps the actual verified history coverage and external archive separate',()=>{
  render(<RuntimeProcesses runtime={runtime} error={null}/>);click('组件分工');click(/历史撮合引擎/);
  const detail=screen.getByRole('dialog').textContent;
  for(const text of ['本机公共索引截至 2026-12-18','3 个五分钟月包','开盘风险包已校验','公共分红包尚无已校验缓存','9 个开盘日期目录','标准 0.05% / 1%'])expect(detail).toContain(text);
  expect(services(runtime).find(c=>c.id==='l2')?.level).toBe('unknown');
});
it('separates idle conversations, active accounts, trade, event and market evidence',()=>{
  const view=render(<RuntimeProcesses runtime={runtime} error={null}/>);
  click('Bot 状态');
  expect(screen.getAllByText('会话 · 空闲')).toHaveLength(2);
  expect(screen.getByText('经营中')).toBeTruthy();
  expect(screen.getByText('午休 · 上次核对 11:30')).toBeTruthy();
  expect(screen.getByText('本机 4 · 已确认 3 · 待核')).toBeTruthy();
  view.rerender(<RuntimeProcesses runtime={{...runtime,fundRuntime:[{...runtime.fundRuntime![0]!,monitor:{label:'行情待核',issue:true}}]}} error={null}/>);
  expect(screen.getByText('行情待核').className).toContain('rt-bad');
  expect(session({...runtime.bots[0]!,process:'inactive'})).toBe('未启用');
});
it('shows unregistered timers, engine degradation and normal waiting independently',()=>{
  const job={name:'new-job',enabled:true,process:'running' as const,pid:1,busySince:null,intervalMs:60000,nextAt:1000,startedAt:null,completedAt:null,failedAt:null,recoveredAt:null,restarts:0};
  const data=services({...runtime,schedules:[job]});
  expect(new Set(catalog.map(c=>c.id)).size).toBe(catalog.length);
  expect(data.filter(c=>c.group==='待补说明')).toHaveLength(1);
  expect(data.find(c=>c.id==='radar')?.level).toBe('warn');
  expect(data.find(c=>c.id==='guard')?.state).toBe('午休待命');
  expect(data.find(c=>c.id==='market')?.state).toBe('待确认');
  expect(timerEvidence(job,1000).state).toBe('等待首次检查');
  expect(timerEvidence(job,17000).level).toBe('warn');
});
it('uses Shanghai boundaries and never guesses a trading day without calendar coverage',()=>{
  const next=(time:string,sessionDay=true)=>nextStage({...runtime,snapshot:{at:Date.parse('2026-12-31T'+time+':00+08:00'),sessionDay,nextDay:null} as Runtime['snapshot']});
  expect(next('08:49')).toContain('08:50');expect(next('11:31')).toContain('12:55');
  expect(next('14:59')).toContain('15:00');expect(next('15:05')).toContain('待核');expect(next('10:10',false)).toContain('待核');
});
