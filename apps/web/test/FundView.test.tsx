import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { FundReview } from '@chives/server/protocol';
import catalog from '../../../config/fund-strategies.json';
import { FundView } from '../src/components/FundView';
import { jsonResponse, makeBot } from './testUtils';

afterEach(()=>{
  cleanup();
  vi.unstubAllGlobals();
});

it('reads the existing review and expands strategy-specific evidence and test-only proposals',async()=>{
  const review:FundReview={
    date:'2026-12-10',strategy:'sector',version:'sector-v1',snapshot:'digest',
    checks:[{label:'中证全指全收益对照',state:'待核',detail:'基准不足'}],
    focus:{title:'行业相对强度及内部广度',observations:[
      {code:'600000.SH',name:'浦发银行',events:['观察'],metrics:{'行业内部广度':0.52},source:'申万行业数据'},
    ]},
    proposals:[{id:'sector/v1/1',title:'复核行情缺口',days:['2026-12-10'],test:'用独立开盘报价重放',status:'待独立回测'}],
  };
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')?{}:{
    status:'running',initial:1000000,days:2,drawdown:0,last:null,trades:[],curve:[],
    reviews:[{date:review.date,lines:[],details:review},{date:'2026-12-09',lines:['既有复盘记录']}],
  })));
  render(<FundView bot={makeBot({id:'sector_fund',name:'风向标'})} workbench/>);
  fireEvent.click(await screen.findByText('每日复盘'));
  const reviewDate=screen.getByRole('combobox',{name:'每日复盘日期'});
  fireEvent.change(reviewDate,{target:{value:'2026-12-09'}});
  expect(screen.getByText('既有复盘记录')).toBeTruthy();
  fireEvent.change(reviewDate,{target:{value:review.date}});
  expect(screen.queryByText('既有复盘记录')).toBeNull();
  const disclosure=screen.getByText('复盘检查 · 1 项');
  fireEvent.click(disclosure);
  expect(screen.getByText('基准不足')).toBeTruthy();
  expect(screen.getByText('行业相对强度及内部广度')).toBeTruthy();
  expect(screen.getByText(/行业内部广度 0.52/)).toBeTruthy();
  expect(screen.getByText(/申万行业数据/)).toBeTruthy();
  expect(screen.getByText(/待独立回测/)).toBeTruthy();
});

it('paginates review dates and fetches a day outside the recent report',async()=>{
  const days=Array.from({length:11},(_,i)=>'2026-12-'+String(i+1).padStart(2,'0'));
  vi.stubGlobal('fetch',vi.fn(async input=>{
    const url=String(input);
    if(url.includes('strategy-backtest-accuracy'))return jsonResponse({});
    if(url.includes('view=review&date=2026-12-01'))return jsonResponse({date:days[0],lines:['旧日复盘已读取']});
    return jsonResponse({status:'running',initial:1000000,days:11,drawdown:0,last:null,trades:[],
      reviewDates:days,curve:days.map(date=>({date,equity:1000000})),reviews:[{date:days.at(-1),lines:['最近一日复盘']}]});
  }));
  render(<FundView bot={makeBot({id:'sector_fund',name:'风向标'})} workbench/>);
  fireEvent.click(await screen.findByText('每日复盘'));
  const picker=screen.getByRole('combobox',{name:'每日复盘日期'});
  const paging=screen.getByRole('group',{name:'每日复盘日期分页'});
  expect(within(picker).getAllByRole('option')).toHaveLength(10);
  fireEvent.click(within(paging).getByRole('button',{name:'较早'}));
  expect(await screen.findByText('旧日复盘已读取')).toBeTruthy();
  expect(within(picker).getAllByRole('option')).toHaveLength(1);
  fireEvent.click(within(paging).getByRole('button',{name:'较新'}));
  expect(screen.getByText('最近一日复盘')).toBeTruthy();
});

it('separates buy and sell orders and opens an earlier omission from the correct date',async()=>{
  const select=vi.fn();
  const day='2026-12-08';
  const mock=vi.fn(async input=>{
    const path=String(input);
    if(path.includes('strategy-backtest-accuracy'))return jsonResponse({});
    if(path.includes('view=omissions'))return jsonResponse({dates:[day],records:path.includes('date='+day)?
      [{code:'600000.SH',reason:'当日预算不足'}]:[]});
    const order={date:'2026-12-09',status:'已成交',shares:100,price:10,cost:5,signal:day,reason:'规则触发'};
    return jsonResponse({status:'running',initial:1000000,days:1,drawdown:0,last:null,reviews:[],curve:[],
      trades:[{...order,side:'买入',name:'买入样本',code:'600001.SH'},{...order,side:'卖出',name:'卖出样本',code:'600002.SH'}]});
  });
  vi.stubGlobal('fetch',mock);
  render(<FundView bot={makeBot({id:'sector_fund',name:'风向标'})} workbench select={select}/>);
  const records=await screen.findByText('调仓记录 · 2');
  const plan = screen.getByText('次日计划', {selector:'summary'});
  const planDetails = plan.closest('details')!;
  expect(records.compareDocumentPosition(plan)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(planDetails.open).toBe(false);
  fireEvent.click(plan);
  expect(planDetails.open).toBe(true);
  fireEvent.click(plan);
  expect(planDetails.open).toBe(false);
  fireEvent.click(records);
  const filter=screen.getByRole('group',{name:'按调仓方向筛选'});
  expect(within(filter).getAllByRole('button').map(button=>button.textContent)).toEqual(['买入','卖出']);
  expect(within(filter).getByRole('button',{name:'买入',pressed:true})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'卖出',exact:true}));
  expect(screen.getByRole('button',{name:/卖出样本/})).toBeTruthy();
  expect(screen.queryByRole('button',{name:/买入样本/})).toBeNull();
  const omissions=screen.getByText('评估记录 · 0').closest('details')!;
  omissions.open=true;
  fireEvent(omissions,new Event('toggle'));
  await screen.findByRole('option',{name:day});
  fireEvent.change(screen.getByRole('combobox',{name:'评估记录日期'}),{target:{value:day}});
  const omitted=await screen.findByRole('link',{name:/600000.SH/});
  expect(omitted.getAttribute('href')).toBe('https://quote.eastmoney.com/sh600000.html');
  fireEvent.click(screen.getByRole('button',{name:'引用评估 600000.SH'}));
  expect(select).toHaveBeenCalledWith(day+' 600000.SH 为什么没买 当日预算不足');
});

it('renders archived rule values separately from allocation and preserves a legacy explanation',async()=>{
  const date='2026-12-09';
  const fill={date:'2026-12-10',side:'买入',signal:date,status:'已成交',shares:100,price:7.1,cost:5};
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')?{}:{
    status:'running',initial:1000000,days:1,drawdown:0,last:null,reviews:[],curve:[],trades:[
      {...fill,name:'海油工程',code:'600583.SH',reason:'旧记录中的通道上沿 7.15',
        strategyBasis:{source:'settlement',events:['可买入'],snapshot:'old',checks:[]}},
      {...fill,name:'核验样本',code:'600001.SH',reason:'引擎状态及配置文字',
        strategyBasis:{source:'decision',events:['可买入'],snapshot:'new',modelReason:'试建小仓',
          checks:[{stage:'买入',operator:'gt',label:'收盘突破前 55 日最高价',passed:true,actual:7.1,threshold:6.81}]}},
      {...fill,name:'预算样本',code:'600002.SH',strategyBasis:{source:'decision',events:['可买入'],snapshot:'structured',
        checks:[],modelReason:'试建仓位',modelReasonSource:'model-selection'}},
    ],
  })));
  render(<FundView bot={makeBot({id:'turtle_fund',name:'海龟王'})} workbench/>);
  fireEvent.click(await screen.findByText('调仓记录 · 3'));
  const old=screen.getByRole('link',{name:/海油工程/}).closest('.fund-record');
  const current=screen.getByRole('link',{name:/核验样本/}).closest('.fund-record');
  expect(old?.textContent).toContain('策略信号 · 2026-12-09 · 可买入');
  expect(old?.textContent).toContain('原记录未保存条件明细');
  expect(old?.textContent).toContain('原始委托理由 · 旧记录中的通道上沿 7.15');
  expect(current?.textContent).toContain('收盘突破前 55 日最高价 · 7.1 > 6.81');
  expect(current?.textContent).toContain('模型配置理由（未核实） · 试建小仓');
  expect(screen.getByRole('link',{name:/预算样本/}).closest('.fund-record')?.textContent).toContain('模型配置意图 · 试建仓位');
});


it('displays seven independent holding columns with fixed prices and profit colors',async()=>{
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')?{}:{
    status:'running',note:'盘中 · 3 笔成交',initial:1000000,days:1,drawdown:0,reviews:[],curve:[],trades:[],
    last:{date:'2026-12-10',cash:900000,equity:1000000,pending:[],gaps:[],omissions:[],positions:[
      {name:'上涨样本',code:'600000.SH',shares:1000,cost:2990,close:3,trend:'新建仓'},
      {name:'下跌样本',code:'600001.SH',shares:100,cost:500,close:4.9,trend:'持有'},
    ]},
  })));
  render(<FundView bot={makeBot({id:'volume_fund',name:'量先知'})} workbench/>);
  const table=within(await screen.findByRole('region',{name:'当前持仓明细'}));
  expect(table.getAllByRole('columnheader').map(cell=>cell.textContent))
    .toEqual(['股票','持股数','仓位','持仓平均成本','现价','盈亏','趋势状态']);
  expect(table.getByText('1,000 股')).toBeTruthy();
  expect(table.getByText('3.00')).toBeTruthy();
  expect(table.getByText('4.90')).toBeTruthy();
  expect(table.getByText('+0.33%').className).toBe('fund-pnl--gain');
  expect(table.getByText('-2.00%').className).toBe('fund-pnl--loss');
  expect(screen.queryByText(/盘中 · 3 笔成交/)).toBeNull();
});

it('renders each official manager using its registered accuracy and leaves the advisor without a metric',async()=>{
  const path=resolve(dirname(fileURLToPath(import.meta.url)),'../public/strategy-backtest-accuracy.json');
  const ledger=JSON.parse(readFileSync(path,'utf8')) as Record<string,{percent:number;sample:{wins:number;exits:number;proxy:boolean}}>;
  expect(Object.keys(ledger).sort()).toEqual(catalog.map(spec=>spec.botId).sort());
  const expected=catalog.map(({botId})=>{
    const {percent}=ledger[botId]!;
    expect(typeof percent).toBe('number');
    expect(percent).toBeGreaterThanOrEqual(0);
    expect(percent).toBeLessThanOrEqual(100);
    const {wins,exits,proxy}=ledger[botId]!.sample;
    expect(percent).toBe(Number((100*wins/exits).toFixed(2)));
    return '回测准确率 '+percent.toFixed(2)+'%（'+wins+'/'+exits+' 笔）'+(proxy?' · 财务代理':'')+(exits<10?' · 样本少':'');
  });
  vi.stubGlobal('fetch',vi.fn(async input=>{
    const url=String(input);
    if(url.includes('strategy-backtest-accuracy'))return jsonResponse(ledger);
    const botId=new URL(url,'http://localhost').pathname.split('/').at(-1)??'';
    return jsonResponse({status:'new',trades:[],backtestAccuracyKey:Object.hasOwn(ledger,botId)?botId:null});
  }));
  render(<>
    {catalog.map(({botId,name})=><FundView key={botId} bot={makeBot({id:botId,name})} workbench/>)}
    <FundView bot={makeBot({id:'advisor',name:'总顾问'})} workbench/>
  </>);
  const metrics=await screen.findAllByText(/^回测准确率 /);
  expect(metrics.map(element=>element.textContent)).toEqual(expected);
  expect(metrics.every(element=>!element.closest("header"))).toBe(true);
  expect(within(screen.getByRole('region',{name:'总顾问模拟账户'})).queryByText(/回测准确率/)).toBeNull();
});

it('shows a later measured accuracy from the same ledger field',async()=>{
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')
    ?{wave_fund:{percent:57.6}}:{status:'new',trades:[],backtestAccuracyKey:'wave_fund'})));
  render(<FundView bot={makeBot({id:'wave_fund',name:'主升浪'})} workbench/>);
  expect(await screen.findByText('本策略历史数据回测准确率为57.60%')).toBeTruthy();
});

it('does not show official accuracy for a clone using the same local ID',async()=>{
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')
    ?{wave_fund:{percent:57.6}}
    :{status:'running',initial:1000000,days:0,trades:[],curve:[],reviews:[],backtestAccuracyKey:null})));
  render(<FundView bot={makeBot({id:'wave_fund',name:'察波客'})} workbench/>);
  expect(await screen.findByText('当前版本回测准确率待测定')).toBeTruthy();
  expect(screen.queryByText(/57\.60%/)).toBeNull();
});

it.each([
  ['second','当前版本回测准确率待测定'],
  ['measured','本策略历史数据回测准确率为63.20%'],
  ['original','本策略历史数据回测准确率为57.60%'],
])('looks up accuracy for active rules after version changes (%s)',async(version,expected)=>{
  const ruleTransitions=[{from:'original',to:'second',effectiveDay:'2026-12-09'},
    ...(version==='second'?[]:[{from:'second',to:version,effectiveDay:'2026-12-10'}])];
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')
    ?{wave_fund:{percent:57.6,versions:{measured:63.2}}}
    :{status:'running',initial:1000000,days:1,trades:[],curve:[],reviews:[],version,ruleTransitions,backtestAccuracyKey:'wave_fund'})));
  render(<FundView bot={makeBot({id:'wave_fund',name:'主升浪'})} workbench/>);
  expect(await screen.findByText(expected)).toBeTruthy();
});

it.each([undefined,'今年以来'] as const)('opens on the full history and allows all current periods (saved %s)',async(saved)=>{
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')?{}:{
    status:'running',initial:1000000,days:2,drawdown:0,last:null,trades:[],curve:[],reviews:[],
  })));
  const bot=makeBot({id:'spring_fund',name:'假摔王'});
  if(saved)bot.fundCards={profileTab:'identity',performancePeriod:saved,boardStage:'watch'};
  render(<FundView bot={bot} workbench/>);
  const group=await screen.findByRole('group',{name:'业绩曲线区间'});
  const buttons=within(group).getAllByRole('button');
  expect(buttons.map(b=>b.textContent)).toEqual(['历史以来','近一年','近半年','近三月','近一月']);
  expect(within(group).getByRole('button',{pressed:true})).toBe(buttons[0]);
  for(const button of buttons){
    fireEvent.click(button);
    expect(within(group).getByRole('button',{pressed:true})).toBe(button);
  }
});

async function performance(curve:{date:string;equity:number|null;asOf?:string}[],
  benchmark:{date:string;close:number;asOf?:string}[],benchmarkBaseDate?:string){
  const point=curve.at(-1)!;
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')?{}:{
    status:'running',initial:1000000,days:curve.filter(row=>!row.asOf).length,drawdown:0,trades:[],reviews:[],
    curve,benchmark,benchmarkBaseDate,liveAsOf:point.asOf,last:{...point,cash:1000000,pending:[],gaps:[],omissions:[],positions:[]},
  })));
  render(<FundView bot={makeBot({id:'spring_fund',name:'假摔王'})} workbench/>);
  return within(await screen.findByRole('group',{name:'业绩曲线区间'}));
}

it('includes the live valuation once in every period, with the same endpoint as the card',async()=>{
  const date='2026-12-16',asOf=date+'T03:30:12Z';
  const group=await performance([{date:'2026-12-09',equity:1000000},{date:'2026-12-15',equity:1019061.27},
    {date,equity:1010456.48,asOf}],[{date:'2026-12-09',close:3995.848},{date:'2026-12-15',close:3991.326},
    {date,close:4003.67,asOf}]);
  expect(screen.getByText('今年累计收益').textContent).toContain('1.05%');
  expect(screen.getByText('当日涨跌').textContent).toContain('-0.84%');
  for(const button of group.getAllByRole('button')){
    fireEvent.click(button);
    expect(screen.getByText('区间收益 1.05% · 中证全指全收益 0.20%')).toBeTruthy();
    expect(screen.getByText('中证全指全收益 · 11:30')).toBeTruthy();
    expect(document.querySelectorAll('.fund-performance circle')).toHaveLength(2);
    expect(document.querySelector('.fund-performance path:last-of-type')?.getAttribute('d')?.match(/L/g)).toHaveLength(2);
  }
});

it('uses the prior year close including first-session losses, with no duplicate after settlement',async()=>{
  const dates=['2025-12-30','2025-12-31','2026-01-02'];
  await performance(dates.map((date,i)=>({date,equity:[1000000,1100000,990000][i]!})),
    dates.map((date,i)=>({date,close:[4000,4200,4410][i]!})));
  expect(screen.getByText('区间收益 -1.00% · 中证全指全收益 10.25%')).toBeTruthy();
  expect(screen.getByText('今年累计收益').textContent).toContain('-10.00%');
  expect(document.querySelector('.fund-period-caption')?.textContent).toBe('2025-12-302026-01-02');
});

it.each([
  ['2024-08-31','2024-02-29','2024-03-01'],
  ['2026-08-31','2026-02-27','2026-03-02'],
  ['2026-12-29','2026-06-29','2026-06-30'],
])('anchors the half year at the last available close six calendar months before %s',async(end,start,next)=>{
  const dates=['2023-11-01',start,next,end];
  const group=await performance(dates.map((date,i)=>({date,equity:[900000,1100000,1000000,990000][i]!})),
    dates.map((date,i)=>({date,close:[3900,4200,4000,4410][i]!})));
  fireEvent.click(group.getByText('近半年'));
  expect(document.querySelector('.fund-period-caption')?.textContent).toBe(start+end);
  expect(screen.getByText('区间收益 -10.00% · 中证全指全收益 5.00%')).toBeTruthy();
});

it('tracks the closest plotted day at scaled widths, handles gaps and dismisses the tooltip',async()=>{
  const dates=['2026-05-29','2026-06-29','2026-07-01','2026-12-29'];
  const group=await performance(dates.map((date,i)=>({date,equity:[1000000,1100000,1210000,990000][i]!})),
    [{date:dates[0]!,close:3900},{date:dates[1]!,close:4200},{date:dates[3]!,close:4410}]);
  const plot=screen.getByRole('img',{name:'假摔王与中证全指全收益区间累计收益'});
  vi.spyOn(plot,'getBoundingClientRect').mockReturnValue(new DOMRect(100,100,640,300));
  fireEvent.pointerMove(plot,{clientX:101});
  expect(screen.getByRole('tooltip').textContent).toBe('2026-05-29假摔王0.00%中证全指全收益0.00%');
  fireEvent.click(group.getByText('近半年'));
  expect(screen.queryByRole('tooltip')).toBeNull();
  const half=screen.getByRole('img',{name:/区间累计收益/});
  vi.spyOn(half,'getBoundingClientRect').mockReturnValue(new DOMRect(100,100,640,300));
  fireEvent.pointerMove(half,{clientX:421});
  expect(screen.getByRole('tooltip').textContent).toBe('2026-07-01假摔王10.00%中证全指全收益—');
  expect(half.querySelectorAll('g circle')).toHaveLength(1);
  fireEvent.pointerMove(half,{clientX:739});
  expect(screen.getByRole('tooltip').textContent).toBe('2026-12-29假摔王-10.00%中证全指全收益5.00%');
  fireEvent.pointerLeave(half);
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.keyDown(half,{key:'Home'});
  fireEvent.keyDown(half,{key:'ArrowRight'});
  expect(screen.getByRole('tooltip').textContent).toContain('2026-07-01');
  fireEvent.keyDown(half,{key:'Escape'});
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('shows the first live point against capital and previous close',async()=>{
  const date='2026-01-02',asOf=date+'T03:00:00Z';
  await performance([{date,equity:990000,asOf}],[{date:'2025-12-31',close:4000},{date,close:4040,asOf}],'2025-12-31');
  expect(screen.getByText('区间收益 -1.00% · 中证全指全收益 1.00%')).toBeTruthy();
  expect(document.querySelectorAll('.fund-performance circle')).toHaveLength(2);
  const plot=screen.getByRole('img',{name:/区间累计收益/});
  vi.spyOn(plot,'getBoundingClientRect').mockReturnValue(new DOMRect(100,100,320,150));
  fireEvent.pointerMove(plot,{clientX:120});
  expect(screen.getByRole('tooltip').textContent).toBe('2026-01-02假摔王-1.00%中证全指全收益1.00%');
  expect(plot.querySelector('g line')?.getAttribute('x1')).toBe('312');
});

it('does not replace missing closes or index prices with capital or the previous price',async()=>{
  const group=await performance([{date:'2025-12-31',equity:null},{date:'2026-01-02',equity:990000}],
    [{date:'2025-12-31',close:4000}]);
  expect(screen.getByText('当日涨跌').textContent).toContain('—');
  expect(screen.getByText('区间收益 -1.00% · 中证全指全收益 —')).toBeTruthy();
  expect(screen.getByText('今年累计收益').textContent).toContain('—');
  fireEvent.click(group.getByText('近半年'));
  const plot=screen.getByRole('img',{name:/区间累计收益/});
  fireEvent.keyDown(plot,{key:'Home'});
  expect(screen.getByRole('tooltip').textContent).toContain('假摔王—');
  fireEvent.keyDown(plot,{key:'End'});
  expect(screen.getByRole('tooltip').textContent).toContain('中证全指全收益—');
});

it('keeps candidate wins out of the current version and distinguishes a measured zero',async()=>{
  const sample={version:'v1',through:'2026-12-15',wins:0,exits:3,percent:0,proxy:true,
    candidate:{label:'过滤实验',wins:1,exits:2,percent:50}};
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('strategy-backtest-accuracy')
    ?{wave_fund:{percent:0,sample}}:{status:'new',trades:[],version:'v1',backtestAccuracyKey:'wave_fund'})));
  render(<FundView bot={makeBot({id:'wave_fund'})} workbench/>);
  const metric=await screen.findByText('回测准确率 0.00%（0/3 笔） · 财务代理 · 样本少');
  expect(metric.tagName).toBe('SUMMARY');
  expect(screen.getByText('候选（未启用） · 过滤实验 · 50.00%（1/2 笔）')).toBeTruthy();
});

it('keeps replay dates and fallback backtest text out of the performance header',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>jsonResponse({
    status:'running',initial:1000000,days:1,trades:[],curve:[],reviews:[],replayThrough:'2026-12-25'
  })));
  const {container}=render(<FundView bot={makeBot({id:'sample_fund',name:'示例基金'})} workbench/>);
  await screen.findByText('业绩曲线');
  expect(container.querySelector('.fund-card > header')?.textContent).toBe('示例基金');
  expect(screen.queryByText(/历史模拟至|回测准确率/)).toBeNull();
});
