import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import catalog from '../../../config/fund-strategies.json';
import {BotInfoPanel,BotDetailsContext} from '../src/components/BotInfoPanel';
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
  let paused=false;
  const fetcher=vi.fn(async (input,init?:RequestInit)=>{
    const url=new URL(String(input),'http://localhost');
    if(url.pathname.endsWith('/bot-guide'))return jsonResponse({strategyGuide:{id:spec.id,title:'本机放量策略',markdown:'## 参考来源\n\n独立版本'}});
    if(url.pathname.endsWith('/bot-management'))return jsonResponse({questions:{},bots:[],pool:[spec],portraits:[]});
    if(url.pathname.endsWith('/strategy-catalog')||url.pathname.endsWith('/strategy-library'))return jsonResponse([spec]);
    if(url.pathname.endsWith('/strategy-board/volume'))return jsonResponse({
      date:day,dates:[day],version:'v1',coverage:{valid:1,expected:1,status:'complete'},total:0,stocks:[],counts:{观察:0},
    });
    if(url.searchParams.get('view')==='selection')return jsonResponse({date:day,complete:true,counts:{research:0,plans:1,sell:0,exits:0,trades:0,ordered:1,qualified:0},rows:[],total:1});
    if(init?.method==='PUT')paused=true;
    if(url.pathname.endsWith('/funds/'+bot.id))return jsonResponse({
      initial:1_000_000,status:paused?'paused':'running',days:2,drawdown:0,changes:[],
      series:[['2026-12-08',1_000_000,100,0,0,0],[day,1_003_000,102,0,0,1]],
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
  await within(account).findByRole('region',{name:'业绩曲线'});
  expect(within(account).getByRole('heading',{name:/当前持仓/})).toBeTruthy();
  expect(await within(account).findByRole('button',{name:/调仓记录.*0/})).toBeTruthy();
  expect(within(account).queryByText(/评估记录/)).toBeNull();
  expect(within(account).queryByText('每日复盘')).toBeNull();
  expect(within(account).getByRole('button',{name:'进入Bot'})).toBeTruthy();
  fireEvent.click(within(account).getByRole('button',{name:/浦发银行/}));
  expect(open).toHaveBeenCalledWith({botId:bot.id,reference:expect.stringContaining('浦发银行 600000.SH')});
  expect(within(workbench).getByRole('heading',{name:'策略选股'})).toBeTruthy();
  expect(fetcher.mock.calls.some(([input])=>String(input).endsWith('/funds/'+bot.id+'?view=pulse'))).toBe(true);
  fireEvent.click(within(account).getByRole('button',{name:'暂停运行'}));
  await within(account).findByRole('button',{name:'恢复运行'});
  expect(within(account).getByText('+2.00%')).toBeTruthy();

  const info=within(screen.getByRole('region',{name:'Bot资料区'}));
  const avatar=info.getByRole('button',{name:'查看'+bot.name+'的 Bot 详情'});
  const openArchive=info.getByRole('button',{name:'Bot档案'});
  expect(avatar.nextElementSibling).toBe(openArchive);
  expect(info.queryByRole('button',{name:'Bot详情'})).toBeNull();
  expect(screen.queryByText('策略使用：')).toBeNull();
  fireEvent.click(openArchive);
  const archive=await screen.findByRole('dialog',{name:'Bot档案'});
  fireEvent.click(within(archive).getByRole('button',{name:'策略详解'}));
  await within(archive).findByRole('heading',{name:'参考来源'});
  market.unmount();

  const settings=render(<StrategyManagement/>);
  expect(await screen.findByRole('link',{name:/创建 Bot/})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'策略详解'})).toBeNull();
  expect(screen.queryByText(spec.title)).toBeNull();
  settings.unmount();

  fetcher.mockClear();
  render(<BotInfoPanel bot={bot} onUpdate={()=>{}} onOpenDeliverable={()=>{}}/>);
  const conversationInfo=within(screen.getByRole('region',{name:'Bot资料区'}));
  const conversationGuide=await conversationInfo.findByRole('button',{name:'Bot档案',exact:true});
  expect(conversationInfo.getByRole('button',{name:'查看'+bot.name+'的 Bot 详情'}).nextElementSibling).toBe(conversationGuide);
  expect(conversationInfo.queryByRole('button',{name:'策略详解'})).toBeNull();
  fireEvent.click(conversationGuide);
  fireEvent.click(await screen.findByRole('button',{name:'策略详解'}));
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
    if(url.searchParams.get('view')==='pulse')return jsonResponse({series:[]});
    return jsonResponse([]);
  }));
  render(<BotInfoPanel bot={bot} onUpdate={()=>{}} onOpenDeliverable={()=>{}}/>);
  await screen.findByText('我用周线确认趋势，用日线定位买点。');
  fireEvent.click(screen.getByRole('button',{name:'Bot档案'}));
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

it('opens details from the management portrait and the local strategy from the footer',async()=>{
 const bot=makeBot({id:'demo_fund',name:'示例盘',type:'fund',hired:true});
 vi.stubGlobal('fetch',async(input:string)=>{
   if(String(input).includes('bot-management'))return jsonResponse({bots:[{...bot,portrait:'man-01',status:'running',title:'趋势',intro:'示例',equity:100,initial:100,holdings:0}],pool:[]});
   if(String(input).includes('bot-persona'))return jsonResponse({persona:'示例盘的人格'});
   return jsonResponse({bot,canDelegateTo:[],tools:{code:"none"},memory:{items:[]},workspace:{path:""},mcp:[],skills:[],routines:[],watches:[],entries:[],files:[],role:'示例职责',strategyGuide:{id:bot.id,title:'本机投资规则',markdown:'## 买入\n\n按组合权重进行确认。'}});
 });
 render(<BotDetailsContext.Provider value={{bots:[bot],onUpdate:()=>{},onOpenDeliverable:()=>{}}}><StrategyManagement/></BotDetailsContext.Provider>);
 const details=await screen.findByRole('button',{name:'查看示例盘的 Bot 详情'});
 const guide=screen.getByRole('button',{name:'策略详解'});
 expect(details.closest('header')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Bot详情'})).toBeNull();
 fireEvent.click(details);
 expect(await screen.findByText('示例盘的人格')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'更换头像'})).toBeNull();
 expect(screen.queryByText('后台用量与预算')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'工具与权限'}));
 expect(screen.getByText('后台用量与预算')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Bot管理'}));
 expect(screen.queryByText('后台用量与预算')).toBeNull();
 expect(screen.getByRole('button',{name:'更换头像'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'任务管理'})).toBeTruthy();
 expect((screen.getByDisplayValue(bot.id) as HTMLInputElement).readOnly).toBe(true);
 fireEvent.change(screen.getByLabelText('中文名'),{target:{value:'短名'}});
 fireEvent.click(screen.getByRole('button',{name:'保存资料'}));
 expect(screen.getByText('中文名须为 3～10 个汉字。')).toBeTruthy();
 fireEvent(screen.getByRole('dialog',{name:'示例盘'}),new Event('close'));
 fireEvent.click(guide);
 expect(await screen.findByRole('heading',{name:'本机投资规则'})).toBeTruthy();
});

it('opens a public Bot URL without loading the market index',async()=>{
 const uid='u_'+'1'.repeat(32), bot='public_fund',version='a'.repeat(64);
 const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
   const path=String(input);
   if(path.includes('/market/site-positions/'))return jsonResponse({items:[],seq:1,total:0,next:null});
   if(path.includes('/market/site-info/'))return jsonResponse({nickname:'测试作者'});
   if(path.includes('/market/bots/'+uid+'/'+bot))return jsonResponse({
     summary:{uid,bot,version,name:'公开测试基金',seq:1,initial:100,equity:100,cash:100},
     state:{trades:[],positions:[],research:[],curve:[]},
     package:{introduction:'公开资料',strategy:{title:'示例策略',rules:'示例规则'}},
     versions:[],
   });
   return jsonResponse({uid});
 });
 vi.stubGlobal('fetch',fetchMock);
 render(<StrategyMarket bots={[]} market detail={uid+'/'+bot} open={()=>{}} onEnter={()=>{}} onRoster={()=>{}} onOpenDeliverable={()=>{}}/>);
 expect(await screen.findByRole('heading',{name:'公开测试基金@测试作者'})).toBeTruthy();
 expect(fetchMock.mock.calls.some(([path])=>String(path).includes('/site-page'))).toBe(false);
});

it.each(['creator','lineage'])('uses a direct %s URL for server-filtered market cards',async(kind)=>{
 const uid='u_'+'2'.repeat(32),bot='public_fund';
 const filter=kind==='creator'?'author':'parent';
 const target=kind==='creator'?uid:uid+'/'+bot;
 const requested=vi.fn();
 vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>{
   const path=new URL(String(input),'http://localhost');
   if(path.pathname.endsWith('/site-page')){
     if(path.searchParams.has('cache'))return jsonResponse(null);
     requested(path.searchParams.get(filter));
     return jsonResponse({cursor:1,bots:[],next:null});
   }
   return jsonResponse({uid});
 });
 render(<StrategyMarket bots={[]} market detail={kind+'/'+target} open={()=>{}} onEnter={()=>{}} onRoster={()=>{}} onOpenDeliverable={()=>{}}/>);
 expect(await screen.findByRole('link',{name:'返回全部市场'})).toBeTruthy();
 expect(requested).toHaveBeenCalledWith(target);
});

it('marks retained research, opens the original signal date and shows completed sales',async()=>{
  const bot=makeBot({id:'fixture_fund',name:'样本基金',type:'fund',fundBoard:'strategy'});
  const first='2026-04-30',last='2026-12-25';
  const fetcher=vi.fn(async input=>{
    const url=new URL(String(input),'http://localhost');
    if(url.pathname.endsWith('/strategy-catalog'))return jsonResponse([{id:bot.id,botId:bot.id,name:bot.name,executor:'fscore'}]);
    const date=url.searchParams.get('date')??last;
    const stage=url.searchParams.get('stage');
    const sale=stage==='exited';
    return jsonResponse({date,dates:[last,first],version:'v1',coverage:{valid:1,expected:1,status:'complete'},total:1,
      accountDate:date,priorDate:first,replayDate:date===first,carried:1,replaySignals:{[first]:1},
      stageCounts:{watch:1,tracking:0,qualified:0,holding:0,planned:0,risk:0,exited:1},
      stocks:[{code:'600000.SH',name:'测试银行',events:[],price:12,change:null,stage,
        historyDate:first,historySource:'历史模拟',historyStage:sale?'exited':'watch',
        ...(sale?{reason:'估值兑现',exitPrice:10.12,shares:300}:{evidence:{fscore:8,previousFscore:4,pbSectorPct:.2}})}]});
  });
  vi.stubGlobal('fetch',fetcher);
  render(<StrategyBoard bot={bot} open={()=>{}}/>);
  expect(await screen.findByText('历史模拟'+first)).toBeTruthy();
  expect(screen.getByText('8/9 分')).toBeTruthy();
  fireEvent.click(screen.getByText('查看当日'));
  expect(await screen.findByText(/历史模拟选股/)).toBeTruthy();
  expect(fetcher.mock.calls.some(([url])=>String(url).includes('date='+first))).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'已卖出 1 只'}));
  expect(await screen.findByText('估值兑现')).toBeTruthy();
  expect(screen.getByText('10.12 元')).toBeTruthy();
  expect(screen.getByRole('textbox',{name:'证券代码或名称'})).toHaveProperty('value','');
});

it('opens the advisor dialog from the portrait above the creation shortcut',async()=>{
  const bot=makeBot({id:'advisor',name:'总顾问'});
  vi.stubGlobal('fetch',async()=>jsonResponse({role:'总顾问',persona:'顾问职责',bot,canDelegateTo:[],tools:{code:'none'},memory:{items:[]},workspace:{path:''},mcp:[],skills:[],routines:[],watches:[],entries:[],files:[]}));
  render(<BotInfoPanel bot={bot} onUpdate={()=>{}} onOpenDeliverable={()=>{}}/>);
  const info=within(screen.getByRole('region',{name:'Bot资料区'}));
  const avatar=info.getByRole('button',{name:'查看总顾问的 Bot 详情'});
  expect(avatar.nextElementSibling).toBe(info.getByRole('button',{name:'创建Bot'}));
  expect(info.getAllByRole('button')).toHaveLength(2);
  expect(info.getByRole('heading',{name:'总顾问'}).parentElement?.nextElementSibling?.tagName).toBe('P');
  fireEvent.click(avatar);
  expect(await info.findByRole('dialog',{name:'总顾问'})).toBeTruthy();
  expect(await info.findByText('顾问职责')).toBeTruthy();
});
