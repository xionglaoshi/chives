import { expect,it } from 'vitest';
import { matchOpening,lot,verifiedBook,type Tick } from '../src/strategies/fund-execution.js';
import { execute,type FundDay } from '../src/strategies/fund.js';

const code='600519.SH';
const day='2026-12-10',prior='2026-12-09',at=new Date(day+'T09:31:00+08:00');
const quote:Tick={code,price:10,prev_close:10,limit_up:11,limit_down:9,volume_shares:15000,quote_time:at.toISOString(),
  order_book:{bids:[{price:9.99,shares:130},{price:9.97,shares:19}],
    asks:[{price:10,shares:100},{price:10.03,shares:130},{price:10.50,shares:2000}]}};
const account=(pending:FundDay['pending'],positions:FundDay['positions']=[]):FundDay=>({
  date:day,cash:10_000,generated:'',equity:10_000,positions,pending,trades:[],omissions:[],gaps:[],snapshot:'',previous:'',evidence:[],review:[],
});

it('records fill by price level, charges fees once and cancels an unfilled buy remainder',()=>{
  const fund=account([{code,name:'测试',signal:prior,budget:5020,side:'买入',reason:'验证盘口'}]);
  execute(fund,prior,[quote],at,true);
  expect(fund.trades[0]).toMatchObject({price:10.015,cost:5.02,shares:200,status:'部分成交',remainder:'买入余量撤销',
    matching:{requestedShares:500,unfilledShares:300,referencePrice:10,slippageBps:15,gross:2003,limitPrice:10.2,
      legs:[{price:10,shares:100},{price:10.03,shares:100}]}});
  expect(fund.cash).toBe(7991.98);
  expect(fund.positions[0]).toMatchObject({shares:200,cost:2008.02,close:10});
  expect(fund.pending).toEqual([]);
});

it('retains an unfilled exit and never splits an odd holding remainder',()=>{
  const position={code,name:'测试',shares:250,cost:2500,bought:prior,close:10,factor:1,trend:'待退出'};
  const order={code,name:'测试',side:'卖出' as const,signal:prior,reason:'机械退出'};
  const fund=account([order],[position]);
  // Isolate odd-lot handling from queue pressure. The separate dice suite
  // exercises failure, partial depth and fixed repeat draws.
  execute(fund,prior,[{...quote,order_book:{...quote.order_book!,asks:[]}}],at,true);
  expect(fund.trades[0]).toMatchObject({shares:100,status:'部分成交',remainder:'剩余持仓待退出',price:9.99,realizedPnl:-6.51,
    matching:{requestedShares:250,unfilledShares:150,gross:999,slippageBps:10}});
  expect(fund.positions[0]).toMatchObject({shares:150,cost:1500});
  expect(fund.pending).toEqual([order]);
  const onlyOdd={...quote,order_book:{bids:[{price:9.99,shares:49}],asks:[]}};
  expect(matchOpening(onlyOdd,lot(code)!,true,150,0)).toMatchObject({failure:expect.any(String)});
  expect(matchOpening({...onlyOdd,order_book:{bids:[{price:9.99,shares:50}],asks:[]}},lot(code)!,true,150,0))
    .toMatchObject({fill:{shares:50}});
});

it('rejects absent, corrupt and out-of-band depth even when turnover is positive',()=>{
  const {order_book,...lastPrint}=quote;
  expect(matchOpening(lastPrint,lot(code)!,false,0,10000)).toEqual({failure:'开盘盘口缺失或待核'});
  expect(matchOpening({...quote,order_book:{asks:[],bids:order_book!.bids}},lot(code)!,false,0,10000))
    .toEqual({failure:'开盘无对手盘'});
  expect(verifiedBook({...quote,order_book:{asks:[{price:10,shares:100.5}],bids:[]}})).toBeUndefined();
  expect(verifiedBook({...quote,order_book:{asks:[{price:10,shares:100}],bids:[{price:10.01,shares:100}]}})).toBeUndefined();
  expect(matchOpening({...quote,order_book:{asks:[{price:8,shares:1000}],bids:[]}},lot(code)!,false,0,10000))
    .toEqual({failure:'盘口价格与当日涨跌停区间冲突',evidenceGap:true});
});

it('uses only completed five-minute windows, freezes size before VWAP, and never invents depth',()=>{
  const end=new Date(day+'T09:35:00+08:00');
  const bar={code,price:10,prev_close:10,limit_up:11,limit_down:9,volume_shares:100000,quote_time:end.toISOString(),
    high:10.3,low:9.8,amount:1005000,source:'test'};
  const policy={scenario:'standard' as const,slipBps:5,capacityBps:100};
  const order={code,name:'测试',signal:prior,budget:5101,side:'买入' as const,reason:'验证均价'};
  function run(bars:typeof bar[],clock=end){
    const fund=account([order]);
    execute(fund,prior,bars,clock,true,[],undefined,{bars,policy});
    return fund;
  }
  const fund=run([bar]);
  expect(fund.trades[0]).toMatchObject({price:10.06,shares:400,matching:{method:'opening-vwap-v1',window:{vwap:10.05}}});
  expect(fund.cash).toBe(5970.96);
  expect(run([{...bar,amount:990000}]).trades[0]?.shares).toBe(400);
  for(const rejected of [run([]),run([bar,bar]),run([bar],at),run([{...bar,amount:1090000}]),
    run([{...bar,volume_shares:20000,amount:200000}]),run([{...bar,quote_time:at.toISOString()}])]){
    expect(rejected.trades[0]?.shares).toBe(0);
    expect(rejected.cash).toBe(10000);
  }
});

it('does not treat unlocked shares as the entire remaining odd lot',()=>{
  const star='688001.SH',rules=lot(star)!;
  const q={...quote,code:star,order_book:{bids:[{price:9.99,shares:500}],asks:[]}};
  expect(matchOpening(q,rules,true,190,0,90)).toMatchObject({failure:expect.any(String)});
  expect(matchOpening(q,rules,true,190,0,190)).toMatchObject({fill:{shares:190}});
  expect(matchOpening(quote,lot(code)!,true,250,0,140)).toMatchObject({fill:{shares:100}});
});
