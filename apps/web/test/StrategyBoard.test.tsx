import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { StrategyBoard } from '../src/components/StrategyMarket';
import { jsonResponse, makeBot } from './testUtils';

afterEach(()=>{
  cleanup();
  vi.unstubAllGlobals();
});

it('diagnoses a security outside the selected list using the chosen date and ignores the previous list response',async()=>{
  const latest='2026-12-09',earlier='2026-12-08';
  const empty={dates:[latest,earlier],version:'v1',coverage:{expected:1,valid:1,status:'complete'},
    total:0,stocks:[],stageCounts:{watch:0,tracking:1,qualified:2,planned:1,holding:1,risk:0,exited:0},priorDate:earlier,accountDate:latest};
  let respondToEarlier!: (response:Response)=>void;
  const oldList=new Promise<Response>(resolve=>{respondToEarlier=resolve;});
  const fetcher=vi.fn(async input=>{
    const path=String(input);
    const params=new URL(path,'http://localhost').searchParams;
    if(path.includes('/strategy-catalog'))return jsonResponse([{id:'volume',botId:'volume_fund',diagnostics:true}]);
    if(path.includes('/holdings-securities.json'))return jsonResponse({'600000.SH':'浦发银行'});
    if(path.includes('/strategy-diagnostics/'))return jsonResponse({date:earlier,criteria:[{stage:'买入',label:'量比'}],
      stocks:[{conditionValues:[[false,1.1,3]],events:[]}]});
    if(params.get('date')===earlier&&!params.get('q'))return oldList;
    if(params.get('stage')==='planned')return jsonResponse({...empty,date:latest,total:1,stocks:[
      {name:'华维设计',code:'920427.BJ',events:['观察','可买入'],price:8.33,change:-.0545,stage:'planned',status:'买入待执行'},
    ]});
    return jsonResponse({...empty,date:params.get('date')??latest});
  });
  vi.stubGlobal('fetch',fetcher);
  const open=vi.fn();
  const {container}=render(<StrategyBoard bot={makeBot({id:'volume_fund',name:'量先知'})} open={open}/>);
  const dialog=container.querySelector('dialog')!;
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  await screen.findByText(new RegExp(latest+' · 日线'));
  const stages=screen.getByRole('group',{name:'按策略阶段查看股票'});
  expect(within(stages).getAllByRole('button')).toHaveLength(7);
  expect(screen.getAllByRole('option').map(row=>row.textContent)).toEqual([latest,earlier]);
  expect(screen.queryByRole('table')).toBeNull();
  expect(fetcher.mock.calls.some(([input])=>String(input).includes('activity=1'))).toBe(true);
  fireEvent.click(within(stages).getByRole('button',{name:'买入待执行 1 只'}));
  const quote=await screen.findByRole('link',{name:/华维设计 920427/});
  expect(quote.getAttribute('href')).toBe('https://quote.eastmoney.com/bj/920427.html');
  expect(screen.getByText('-5.45%').className).toBe('mb-down');
  fireEvent.click(within(stages).getByRole('button',{name:'出现异常放量 0 只'}));
  fireEvent.change(screen.getByRole('combobox',{name:'交易日'}),{target:{value:earlier}});
  fireEvent.change(screen.getByRole('textbox',{name:'证券代码或名称'}),{target:{value:'浦发银行'}});
  await screen.findByText(new RegExp(earlier+' · 日线'));
  await act(async()=>respondToEarlier(jsonResponse({...empty,date:earlier,total:1,stocks:[
    {name:'已被替换的旧结果',code:'600001.SH',events:['观察']},
  ]})));
  expect(screen.queryByText('已被替换的旧结果')).toBeNull();
  const action=await screen.findByRole('button',{name:'逐股诊断'});
  await screen.findByText('该条件下暂无证券。');
  await waitFor(()=>expect((action as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(action);
  expect(await screen.findByText('未满足')).toBeTruthy();
  expect(fetcher.mock.calls.some(([input])=>String(input).includes('/strategy-diagnostics/volume?code=600000.SH&date='+earlier))).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'问AI'}));
  expect(open).toHaveBeenCalledWith({botId:'volume_fund',
    draft:expect.stringContaining('浦发银行（600000.SH）在'+earlier),
    askFile:expect.objectContaining({name:'600000.SH-'+earlier+'-策略依据.json',type:'application/json'}),
  });
});

it('omits the picker when no daily observation or order has been recorded',async()=>{
  vi.stubGlobal('fetch',vi.fn(async input=>jsonResponse(String(input).includes('/strategy-catalog')?
    [{id:'volume',botId:'volume_fund'}]:{waiting:'activity'})));
  render(<StrategyBoard bot={makeBot({id:'volume_fund'})} open={vi.fn()}/>);
  await screen.findByText('暂无选股记录');
  expect(screen.queryByRole('combobox',{name:'交易日'})).toBeNull();
  expect(screen.queryByText('最新收盘')).toBeNull();
});

it('opens a populated tab on a trade-only date and respects a subsequent explicit empty selection',async()=>{
  const date='2026-12-10';
  vi.stubGlobal('fetch',vi.fn(async input=>{
    const path=String(input);
    if(path.includes('/strategy-catalog'))return jsonResponse([{id:'volume',botId:'volume_fund'}]);
    const sale=path.includes('stage=exited');
    return jsonResponse({date,dates:[date],version:'v1',coverage:{expected:0,valid:0,status:'complete'},
      activity:['当日调仓 1 笔 · 样本'],replayDate:true,
      total:sale?1:0,stocks:sale?[{name:'样本',code:'600001.SH',events:[],stage:'exited'}]:[],
      stageCounts:{watch:0,tracking:0,qualified:0,planned:0,holding:0,risk:0,exited:1},priorDate:null,accountDate:date});
  }));
  const {container}=render(<StrategyBoard bot={makeBot({id:'volume_fund'})} open={vi.fn()}/>);
  await screen.findByRole('link',{name:/样本 600001/});
  expect(container.querySelector('[data-stage=exited]')?.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(container.querySelector('[data-stage=watch]')!);
  await screen.findByText('暂无出现异常放量股票');
  expect(screen.queryByRole('table')).toBeNull();
});
