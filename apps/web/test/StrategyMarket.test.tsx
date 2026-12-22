import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import catalog from '../../../config/fund-strategies.json';
import {BotInfoPanel} from '../src/components/BotInfoPanel';
import {StrategyBoard,StrategyManagement,StrategyMarket} from '../src/components/StrategyMarket';
import {jsonResponse,makeBot} from './testUtils';

const originalShowModal=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal');
if(!originalShowModal)Object.defineProperty(HTMLDialogElement.prototype,'showModal',{
  configurable:true,value(this:HTMLDialogElement){this.open=true;},
});

afterEach(()=>{
  cleanup();
  vi.unstubAllGlobals();
});

it('uses the registered strategy board for a local clone occupying the official wave ID',async()=>{
  const bot=makeBot({id:'wave_fund',name:'察波客',type:'fund',fundBoard:'strategy'});
  const day='2026-12-10';
  const fetcher=vi.fn(async input=>{
    const url=new URL(String(input),'http://localhost');
    if(url.pathname.endsWith('/strategy-catalog'))return jsonResponse([{id:bot.id,botId:bot.id,name:bot.name}]);
    return jsonResponse({date:day,dates:[day],version:'wave_fund-v1',coverage:{valid:1,expected:1,status:'complete'},total:0,stocks:[],counts:{}});
  });
  vi.stubGlobal('fetch',fetcher);
  render(<StrategyBoard bot={bot} open={()=>{}}/>);
  expect(await screen.findByText(/日线或策略输入已就绪/)).toBeTruthy();
  expect(fetcher.mock.calls.some(([path])=>String(path).includes('/strategy-board/wave_fund?'))).toBe(true);
  expect(fetcher.mock.calls.some(([path])=>String(path).includes('/desk/surge'))).toBe(false);
});
it('shows the full fund workbench and keeps the official catalog out of Bot management',async()=>{
  const spec=catalog.find(strategy=>strategy.id==='volume')!;
  const bot=makeBot({id:spec.botId,name:spec.name,hired:true});
  const day='2026-12-09';
  const fetcher=vi.fn(async (input,init?:RequestInit)=>{
    const url=new URL(String(input),'http://localhost');
    if(url.pathname.endsWith('/bot-guide'))return jsonResponse({strategyGuide:{id:spec.id,title:'本机放量策略',markdown:'## 参考来源\n\n独立版本'}});
    if(url.pathname.endsWith('/bot-management'))return jsonResponse({questions:{},bots:[],pool:[spec],portraits:[]});
    if(url.pathname.endsWith('/strategy-catalog')||url.pathname.endsWith('/strategy-library'))return jsonResponse([spec]);
    if(url.pathname.endsWith('/strategy-board/volume'))return jsonResponse({
      date:day,dates:[day],version:'v1',coverage:{valid:1,expected:1,status:'complete'},total:0,stocks:[],counts:{观察:0},
    });
    if(url.pathname.endsWith('/funds/'+bot.id))return jsonResponse({
      initial:1_000_000,status:init?.method==='PUT'?'paused':'running',days:2,drawdown:0,
      curve:[{date:'2026-12-08',equity:1_000_000},{date:day,equity:1_003_000}],
      ...(init?.method==='PUT'?{}:{benchmark:[{date:'2026-12-08',close:100},{date:day,close:102}]}),
      last:{date:day,equity:1_003_000,cash:990_000,positions:[],gaps:[],omissions:[],pending:[
        {code:'600000.SH',name:'浦发银行',signal:day,side:'买入',budget:13000,reason:'放量通过'},
      ]},reviews:[],trades:[],
    });
    return jsonResponse({});
  });
  vi.stubGlobal('fetch',fetcher);

  const open=vi.fn();
  const market=render(<StrategyMarket bots={[bot]} market detail={bot.id} onRoster={()=>{}} onEnter={()=>{}} open={open}
    onUpdate={()=>{}} onOpenDeliverable={()=>{}} onOpenWorkspaceMap={()=>{}}/>);
  const workbench=await screen.findByRole('region',{name:'Bot工作台'});
  const account=within(workbench).getByRole('region',{name:bot.name+'模拟账户'});
  await within(account).findByRole('heading',{name:'业绩曲线'});
  expect(within(account).getByRole('heading',{name:'当前持仓'})).toBeTruthy();
  expect(within(account).getByText('调仓记录 · 0')).toBeTruthy();
  expect(within(account).getByText('评估记录 · 0')).toBeTruthy();
  expect(within(account).getByText('每日复盘')).toBeTruthy();
  expect(within(account).getByRole('button',{name:'进入Bot'})).toBeTruthy();
  fireEvent.click(within(account).getByRole('button',{name:/浦发银行/}));
  expect(open).toHaveBeenCalledWith({botId:bot.id,reference:expect.stringContaining('浦发银行 600000.SH')});
  expect(within(workbench).getByRole('heading',{name:bot.name+'策略选股'})).toBeTruthy();
  expect(fetcher.mock.calls.some(([input])=>String(input).endsWith('/funds/'+bot.id+'?view=workbench'))).toBe(true);
  fireEvent.click(within(account).getByRole('button',{name:'暂停运行'}));
  await within(account).findByRole('button',{name:'恢复运行'});
  expect(within(account).getByText(/沪深300 2.00%/)).toBeTruthy();

  const info=within(screen.getByRole('region',{name:'Bot资料区'}));
  expect(document.querySelector('.bot-info__identity')?.closest('button')).toBeNull();
  const video=info.getByRole('button',{name:'Bot详情',exact:true});
  const guide=info.getByRole('button',{name:'策略详解',exact:true});
  expect(video.nextElementSibling).toBe(guide);
  expect(screen.queryByText('策略使用：')).toBeNull();
  fireEvent.click(guide);
  const marketGuide=await screen.findByRole('dialog',{name:'策略详解'});
  await within(marketGuide).findByRole('heading',{name:'参考来源'});
  const marketText=marketGuide.textContent;
  market.unmount();

  const settings=render(<StrategyManagement/>);
  expect(await screen.findByRole('link',{name:/创建 Bot/})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'策略详解'})).toBeNull();
  expect(screen.queryByText(spec.title)).toBeNull();
  settings.unmount();

  fetcher.mockClear();
  render(<BotInfoPanel bot={bot} onUpdate={()=>{}} onOpenDeliverable={()=>{}}/>);
  const conversationInfo=within(screen.getByRole('region',{name:'Bot资料区'}));
  const conversationGuide=await conversationInfo.findByRole('button',{name:'策略详解',exact:true});
  expect(conversationInfo.getByRole('button',{name:'Bot详情',exact:true}).nextElementSibling).toBe(conversationGuide);
  fireEvent.click(conversationGuide);
  expect(await screen.findByRole('heading',{name:'本机放量策略',exact:true})).toBeTruthy();
  expect(fetcher.mock.calls.some(([input])=>String(input).endsWith('/strategy-catalog'))).toBe(false);
});

it('uses the installed Bot introduction and its own strategy guide after cloning',async()=>{
  const bot=makeBot({id:'confirmation_fund2',name:'双线潮',type:'fund',hired:true});
  vi.stubGlobal('fetch',vi.fn(async(input)=>{
    const url=new URL(String(input),'http://localhost');
    if(url.pathname.endsWith('/bot-guide'))return jsonResponse({
      role:'复合策略',
      introduction:'我用周线确认趋势，用日线定位买点。',
      strategyGuide:{id:'confirmation_fund2',title:'双线潮的投资规则',markdown:'## 买入\n\n按组合权重进行确认。'},
    });
    return jsonResponse([]);
  }));
  render(<BotInfoPanel bot={bot} onUpdate={()=>{}} onOpenDeliverable={()=>{}}/>);
  await screen.findByText('我用周线确认趋势，用日线定位买点。');
  fireEvent.click(screen.getByRole('button',{name:'策略详解'}));
  expect(await screen.findByRole('heading',{name:'双线潮的投资规则'})).toBeTruthy();
  expect(screen.getByText('按组合权重进行确认。')).toBeTruthy();
});

it('distinguishes missing daily data from a completed empty screen',async()=>{
  const bot=makeBot({id:'trial_fund',name:'云试盘',type:'fund',fundBoard:'strategy'});
  let ready=false;
  vi.stubGlobal('fetch',async(input:string)=>{
    if(String(input).includes('/strategy-catalog'))return jsonResponse([{id:bot.id,botId:bot.id,name:bot.name}]);
    return jsonResponse(ready?{date:'2026-12-10',dates:[],version:'trial',coverage:{valid:1,expected:1,status:'complete'},total:0,stocks:[],counts:{}}:{waiting:'daily'});
  });
  render(<StrategyBoard bot={bot} open={()=>{}}/>);
  expect(await screen.findByText(/本机尚无可用的收盘日线/)).toBeTruthy();
  ready=true;
  fireEvent.click(screen.getByText('刷新'));
  expect(await screen.findByText(/日线或策略输入已就绪/)).toBeTruthy();
  expect(screen.queryByText(/本机尚无/)).toBeNull();
});
