import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {jsonResponse,makeBot} from './testUtils';
import {FundSignals} from '../src/components/FundSignals';
import {FundDashboard,Ledger} from '../src/components/FundDashboard';
import {ArchiveButton} from '../src/components/FundArchive';

const bot=makeBot({id:'demo_fund',type:'fund',hired:true,name:'测试基金'});
const date='2026-12-28';
const day={date,cash:1010,equity:1010,positions:[],pending:[],gaps:[],review:[]};
const pulse={initial:1000,days:2,trades:0,last:day,absent:2,status:'running',changes:[],
  fundNetAssetValue:1.01,series:[['2026-12-25',1000,100,0,0,0],[date,1010,104,0,0,1]]};
const info={instance:'test-instance',uploadable:true,release:'1.0',sync:{uid:'test',ack:1,requested:1}};
function mock(checks?:{live:string;events:string;daily:string;issue:string;dailyIssue:string;distributionRevision:string}){
  const requests:string[]=[];
  vi.stubGlobal('fetch',async(input:string,init?:RequestInit)=>{
    const url=new URL(input,'http://localhost');
    const view=url.searchParams.get('view');
    requests.push(view??url.pathname);
    if(url.pathname.endsWith('fund-archive')){
      if(init?.method==='POST'){
        expect(JSON.parse(String(init.body))).toEqual({instance:info.instance});
        return jsonResponse({ack:1,requested:2,problem:'等待服务器确认'});
      }
      return jsonResponse(info);
    }
    if(view==='trend')return jsonResponse({series:pulse.series,activityDates:['2026-12-25'],reviewDates:[]});
    if(view==='pulse')return jsonResponse({...pulse,dataChecks:checks});
    if(view==='distributions')return jsonResponse([]);
    if(view==='review')return jsonResponse(null);
    if(view==='day')return jsonResponse({...day,trades:[]});
    if(view==='selection')return jsonResponse({date,complete:true,counts:{research:1,plans:1,sell:0,exits:0,trades:0,ordered:0,qualified:0},
      rows:[{code:'600519.SH',name:'样本股',category:'等待买点',price:55}],total:1});
    return jsonResponse({});
  });
  return requests;
}
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
function dialog(){
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value(this:HTMLDialogElement){this.open=true;}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value(this:HTMLDialogElement){this.open=false;}});
}
it('loads only current cards until a date or a historical screen is requested',async()=>{
  dialog();const calls=mock();
  render(<FundDashboard bot={bot} select={undefined} diagnostics={<p>诊断已载入</p>}/>);
  expect(await screen.findByText('样本股')).toBeTruthy();
  expect(await screen.findByText('1.0100')).toBeTruthy();
  expect(calls.sort()).toEqual(['pulse','selection']);
  expect(screen.queryByText('诊断已载入')).toBeNull();
  expect(screen.queryByText('今年以来')).toBeNull();
  expect(screen.getByText('历史最大回撤')).toBeTruthy();
  expect(screen.queryByText(/估值日未持仓|笔待买入/)).toBeNull();
  expect(within(screen.getByLabelText('业绩区间')).getAllByRole('button').map(b=>b.textContent))
    .toEqual(['历史以来','近一年','近半年','近三月','近一月']);
  fireEvent.click(screen.getByRole('button',{name:'历史选股与诊断'}));
  expect(await screen.findByText('诊断已载入')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/历史回看/}));
  const panel=await screen.findByRole('dialog',{name:'历史回看'});
  expect(await within(panel).findByText('当日持仓')).toBeTruthy();
  expect(calls).toContain('day');
  expect(within(panel).getAllByRole('option').map(o=>o.textContent)).toEqual(['2026-12-25']);
  fireEvent.click(within(panel).getByRole('button',{name:/关闭/}));
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('shows all nine archive areas and never treats queued uploads as accepted',async()=>{
  dialog();const requests=mock();
  render(<ArchiveButton bot={bot} onDetails={()=>{}}/>);
  expect(requests).toHaveLength(0);
  fireEvent.click(screen.getByRole('button',{name:'Bot档案'}));
  const tabs=await screen.findByRole('navigation',{name:'档案分区'});
  expect(within(tabs).getAllByRole('button')).toHaveLength(9);
  await screen.findByText('1.0100');
  fireEvent.click(screen.getByRole('button',{name:'档案上传'}));
  expect(await screen.findByText('等待服务器确认')).toBeTruthy();
  expect(screen.queryByText(/服务器已确认/)).toBeNull();
});

it('waits for the requested sequence and checks only sync status after an upload',async()=>{
  dialog();
  let ack=1,reads=0,pulses=0,posts=0;
  vi.stubGlobal('fetch',async(input:string,init?:RequestInit)=>{
    if(input.includes('view=pulse')){pulses++;return jsonResponse(pulse);}
    if(init?.method==='POST'){posts++;return jsonResponse({requested:3,ack});}
    reads++;
    return jsonResponse({...info,sync:{requested:ack,ack}});
  });
  render(<ArchiveButton bot={bot} onDetails={()=>{}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Bot档案'}));
  await screen.findByText('1.0100');
  vi.useFakeTimers();
  try{
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'档案上传'}));});
    expect(screen.getByText('已排队，等待服务器确认')).toBeTruthy();
    ack=2;
    await act(()=>vi.advanceTimersByTimeAsync(10000));
    expect(screen.queryByText(/服务器已确认/)).toBeNull();
    ack=3;
    await act(()=>vi.advanceTimersByTimeAsync(10000));
    expect(screen.getByText('服务器已确认 · 第 3 次同步')).toBeTruthy();
    await act(()=>vi.advanceTimersByTimeAsync(10000));
    expect({reads,pulses,posts}).toEqual({reads:4,pulses:1,posts:1});
  }finally{vi.useRealTimers();}
});

it('keeps a single interactive performance preview above all archive tabs',async()=>{
  dialog();const requests=mock(),details=vi.fn();
  render(<ArchiveButton bot={bot} onDetails={details}/>);
  fireEvent.click(screen.getByRole('button',{name:'Bot档案'}));
  fireEvent.click(screen.getByRole('button',{name:'查看测试基金的 Bot 详情'}));
  expect(details).toHaveBeenCalledOnce();
  const preview=screen.getByRole('region',{name:'业绩预览'});
  const tabs=screen.getByRole('navigation',{name:'档案分区'});
  await within(preview).findByText('1.0100');
  expect(preview.nextElementSibling).toBe(tabs);
  expect(requests).not.toContain('trend');
  const period=within(preview).getByRole('button',{name:'近半年'});
  fireEvent.click(period);
  const chart=await within(preview).findByRole('img',{name:/区间累计收益/});
  fireEvent.click(within(tabs).getByRole('button',{name:'策略详解'}));
  expect(await screen.findByText('尚无策略说明。')).toBeTruthy();
  expect(screen.getByRole('img',{name:/区间累计收益/})).toBe(chart);
  expect(period.getAttribute('aria-pressed')).toBe('true');
  const plot=within(preview).getByRole('button',{name:/移动查看收益/});
  fireEvent.keyDown(plot,{key:'Home'});
  expect(within(preview).getByRole('status').textContent).toContain('2026-12-25');
  fireEvent.keyDown(plot,{key:'Enter'});
  const history=await screen.findByRole('dialog',{name:'历史回看'});
  await within(history).findByText('当日持仓');
  fireEvent.click(within(history).getByRole('button',{name:/关闭/}));
  expect(within(tabs).getByRole('button',{name:'策略详解'}).getAttribute('aria-pressed')).toBe('true');
  expect(period.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(within(tabs).getByRole('button',{name:'研究看板'}));
  fireEvent.click(screen.getByRole('button',{name:'每日复盘'}));
  expect(await screen.findByText('暂无复盘记录')).toBeTruthy();
  expect(screen.queryByRole('combobox',{name:'选择日期'})).toBeNull();
  expect(requests).not.toContain('review');
  expect(requests.filter(path=>path==='trend')).toHaveLength(1);
});

it('uses the tapped date even when the browser clears hover before click',async()=>{
  dialog();mock();
  render(<ArchiveButton bot={bot} onDetails={()=>{}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Bot档案'}));
  const plot=await screen.findByRole('button',{name:/移动查看收益/});
  vi.spyOn(plot,'getBoundingClientRect').mockReturnValue(new DOMRect(50,0,200,110));
  fireEvent.pointerEnter(plot);
  fireEvent.pointerLeave(plot);
  fireEvent.click(plot,{clientX:60,detail:1});
  const picker=await screen.findByRole('combobox',{name:'选择日期'});
  expect((picker as HTMLSelectElement).value).toBe('2026-12-25');
});

it.each([
  ['plans',false,'暂无计划买入股票'],['research',true,'暂无正在调研的股票'],['sell',false,'暂无等待卖出股票'],
  ['exits',true,'暂无已卖出股票'],['trades',true,'暂无调仓记录'],['research',false,'暂无调研记录']
] as const)('renders only one empty sentence for %s, complete=%s',async(group,complete,label)=>{
  vi.stubGlobal('fetch',async()=>jsonResponse({complete,rows:[],total:0}));
  const {container}=render(<Ledger id={bot.id} group={group}/>);
  await screen.findByText(label);
  expect(container.textContent).toBe(label);
  expect(container.querySelector('table,input')).toBeNull();
});

it('keeps a quiet point on the curve without inserting it into the date menu',async()=>{
  dialog();mock();
  render(<FundDashboard bot={bot} select={undefined} diagnostics={null}/>);
  const plot=await screen.findByRole('button',{name:/移动查看收益/});
  fireEvent.keyDown(plot,{key:'End'});
  fireEvent.keyDown(plot,{key:'Enter'});
  const panel=await screen.findByRole('dialog',{name:'历史回看'});
  await within(panel).findByText('当日持仓');
  expect(within(panel).getByText(date).tagName).toBe('TIME');
  expect(within(panel).queryByRole('option')).toBeNull();
  fireEvent.click(within(panel).getByRole('button',{name:/上一条/}));
  expect((await within(panel).findByRole('option')).textContent).toBe('2026-12-25');
});

it('displays a verified research count while the morning execution snapshot is incomplete',async()=>{
  const facts={complete:false,researchReady:true,touch:true,researchInfo:'最近五个交易日，含盘中打开涨停的股票。',
    counts:{research:2,plans:0,sell:0,exits:0,trades:0,ordered:0,qualified:0}};
  vi.stubGlobal('fetch',async(input:string)=>{
    const url=new URL(input,'http://localhost');
    if(url.searchParams.get('view')==='pulse')return jsonResponse(pulse);
    const research=url.searchParams.get('group')==='research';
    return jsonResponse({...facts,rows:research?[{code:'600001.SH',name:'样本甲',category:'主板观察',price:10,date}]:[],total:research?2:0});
  });
  render(<FundDashboard bot={bot} select={undefined} diagnostics={null}/>);
  expect(await screen.findByText('暂无计划买入股票')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button',{name:/正在调研\s*2/}));
  expect(await screen.findByText('样本甲')).toBeTruthy();
  expect(screen.getByText('最近触板')).toBeTruthy();
  expect(screen.queryByText(facts.researchInfo)).toBeNull();
  expect(screen.queryByText('待核')).toBeNull();
  expect(screen.queryByText(/完整选股快照暂缺/)).toBeNull();
});

it('keeps the archive and its research tab open when Escape closes the nested stock detail',async()=>{
  dialog();mock();
  render(<ArchiveButton bot={bot} onDetails={()=>{}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Bot档案'}));
  const tabs=await screen.findByRole('navigation',{name:'档案分区'});
  fireEvent.click(within(tabs).getByRole('button',{name:'正在调研'}));
  fireEvent.click(await screen.findByRole('button',{name:/依据/}));
  const detail=screen.getByRole('dialog',{name:/样本股/});
  fireEvent(detail,new Event('cancel',{cancelable:true}));
  expect(screen.queryByRole('dialog',{name:/样本股/})).toBeNull();
  expect(screen.getByRole('dialog',{name:'Bot档案'})).toBeTruthy();
  expect(within(tabs).getByRole('button',{name:'正在调研'}).getAttribute('aria-pressed')).toBe('true');
});

it('refreshes the current Bot on a committed event and quotes the updated evidence without sending',async()=>{
  dialog();
  let reads=0;
  const select=vi.fn();
  vi.stubGlobal('fetch',async(input:string)=>{
    const url=new URL(input,'http://localhost');
    if(url.searchParams.get('view')==='pulse')return jsonResponse(pulse);
    const hits=++reads;
    const proof={hits,total:5,asOf:date,version:'1',source:'策略快照',reason:'观察范围内出现突破',
      order:'尚未下单',next:'等量比确认',checks:[{stage:'买入',label:'收盘价',actual:'12.3 元',target:'> 11 元',why:'确认动量',passed:true}]};
    return jsonResponse({complete:true,counts:{research:1,plans:1,sell:0,exits:0,trades:0,ordered:0,qualified:0},
      total:1,rows:[{code:'600001.SH',name:'样本乙',category:'等待买点',price:12.3,proof}]});
  });
  render(<FundDashboard bot={bot} select={select} diagnostics={null}/>);
  expect(await screen.findByText('1 / 5')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/依据/}));
  expect(screen.getByText('确认动量')).toBeTruthy();
  vi.useFakeTimers();
  try{
    const commit=(id:string)=>window.dispatchEvent(new CustomEvent('chives:fund-changed',{detail:id}));
    commit('another_fund');
    await act(()=>vi.advanceTimersByTimeAsync(200));
    expect(reads).toBe(1);
    commit(bot.id);commit(bot.id);
    await act(()=>vi.advanceTimersByTimeAsync(200));
    expect(reads).toBe(2);
    expect(screen.getByText('2 / 5')).toBeTruthy();
  }finally{vi.useRealTimers();}
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'在会话里引用'}));
  expect(select).toHaveBeenCalledOnce();
  expect(select.mock.calls[0]![0]).toContain('确认动量');
  expect(select.mock.calls[0]![0]).toContain('版本 1');
  expect(select.mock.calls[0]![0]).toMatch(/样本乙 600001.SH.*计划买入[\s\S]*收盘价 12.3 元.*> 11 元[\s\S]*等量比确认[\s\S]*尚未下单/);
});

it('keeps shares, cost, floating P&L and missing quotes distinct, reads a holding only on request',async()=>{
  dialog();
  const holdings:string[]=[];
  vi.stubGlobal('fetch',async(input:string)=>{
    const u=new URL(input,'http://localhost');
    const pos={code:'600001.SH',name:'持股甲',shares:100,cost:900,close:10,bought:date,trend:'跟踪'};
    if(u.searchParams.get('view')==='pulse')return jsonResponse({...pulse,last:{...day,positions:[pos,
      {...pos,name:'持股乙',code:'600002.SH',close:0,shares:100.375}]}});
    if(u.searchParams.get('group')==='holding')holdings.push(u.searchParams.get('q')!);
    return jsonResponse({complete:true,counts:{research:0,plans:0,sell:0,exits:0,trades:0},rows:[],total:0});
  });
  render(<FundDashboard bot={bot} select={vi.fn()} diagnostics={null}/>);
  const row=(await screen.findByText('持股甲')).closest('tr')!;
  for(const text of ['100 股','10.00','9.0000','+100.00 元','+11.11%'])expect(row.textContent).toContain(text);
  expect(screen.getByText('持股乙').closest('tr')!.textContent).not.toContain('-900');
  expect(screen.getByText('持股乙').closest('tr')!.textContent).toContain('100.375 股');
  expect(holdings).toEqual([]);
  fireEvent.click(within(row).getByRole('button',{name:/依据/}));
  expect(await screen.findByText('该股票已不在当前持仓中。')).toBeTruthy();
  expect(holdings).toEqual(['600001.SH']);
});

it('distinguishes unavailable minute readings from a measured zero',()=>{
  const stock={name:'观察样本',code:'600001.SH',category:'主板观察'};
  const proof={hits:0,total:1,asOf:date,source:'交易日历',reason:'触及涨停',next:'等下一时段',order:'尚未下单',version:'1',
    checks:[{stage:'买入' as const,label:'量比',actual:'待核',target:'> 1',why:'早盘观测',passed:null}]};
  render(<FundSignals stock={stock} proof={proof} group="正在调研" stale={false} onQuote={undefined}/>);
  expect(screen.getByText('买入信号待观测')).toBeTruthy();
  expect(screen.queryByText('买入信号满足')).toBeNull();
});

it('labels a missing minute and keeps the earlier measured result separate from the live count',()=>{
  const stock={name:'样本',code:'600001.SH',category:'主板观察'};
  const check={stage:'买入' as const,label:'量比',actual:'—',target:'> 1',why:'早盘观测',passed:null,status:'信号过期'};
  const proof={hits:0,total:1,asOf:date,source:'盘中',reason:'触及涨停',next:'等候新行情',order:'尚未下单',version:'1',
    state:'信号过期',checks:[check],lastVerified:{at:date+' 09:40',summary:'实测',checks:[{...check,passed:true,actual:'1.4'}]}};
  render(<FundSignals stock={stock} proof={proof} group="正在调研" stale={false} onQuote={undefined}/>);
  expect(screen.getAllByText('信号过期')).toHaveLength(2);
  fireEvent.click(screen.getByText(/上次实测/));
  expect(screen.getByText(/量比 · 1.4 · 满足/)).toBeTruthy();
  expect(screen.getByText(/不计入当前信号/)).toBeTruthy();
  expect(screen.queryByText('买入信号满足')).toBeNull();
});

it('shows separate checks and refreshes the open dividend tab only on a journal change',async()=>{
  const checks={live:'10:01 已核对',events:'09:32 已核对',daily:'权益分派待核',issue:'',dailyIssue:'权益分派待核',distributionRevision:'v1'};
  const requests=mock(checks);
  render(<FundDashboard bot={bot} select={undefined} diagnostics={null}/>);
  await screen.findByText(/权益分派待核，详见/);
  fireEvent.click(screen.getByRole('button',{name:'运行信息'}));
  const panel=screen.getByLabelText('工作台数据核对');
  expect(panel.textContent).toContain('10:01 已核对');
  expect(panel.textContent).toContain('09:32 已核对');
  expect(panel.textContent).toContain('权益分派待核');
  expect(requests).not.toContain('distributions');
  fireEvent.click(screen.getByRole('button',{name:'权益分派'}));
  await act(async()=>{});
  vi.useFakeTimers();
  try{
    const changed=async()=>{
      window.dispatchEvent(new CustomEvent('chives:fund-changed',{detail:bot.id}));
      await act(()=>vi.advanceTimersByTimeAsync(200));
    };
    await changed();
    expect(requests.filter(v=>v==='distributions')).toHaveLength(1);
    checks.distributionRevision='v2';
    await changed();
    expect(requests.filter(v=>v==='distributions')).toHaveLength(2);
  }finally{vi.useRealTimers();}
});
