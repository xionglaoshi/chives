import { expect,it,vi } from 'vitest';
import type { WaveStock } from '../src/api/protocol.js';
import { AppError } from '../src/errors.js';
import { allocateFund,type Planner } from '../src/strategies/fund-decisions.js';

const date='2026-12-09',now=()=>new Date(date+'T16:00:00+08:00');
const makePool=(length:number):WaveStock[]=>Array.from({length},(_,index)=>({
  code:'600'+String(index).padStart(3,'0')+'.SH',name:'样本'+index,round:1,events:['可买入'],
  price:10,change:0,gap:0,volumeRatio:2,
}));
const basis={date,phase:'close' as const,targetDay:'2026-12-10',snapshot:'historical-snapshot',version:'v1',
  cash:1_000_000,positions:[],milliseconds:1000,now};

it('sends ranked batches with the remaining budget and saves model inputs, replies and billing',async()=>{
  const model:Planner=async (request,callbacks)=>{
    callbacks.onRequest('requested-model','official strategy prompt','prompt-hash');
    callbacks.onReceipt({id:'receipt-'+request.batch.index,model:'served-model',tokens:123});
    return request.candidates.map((candidate,i)=>({code:candidate.code,budget:i===0?100000:0,reason:'按共用账本预算'}));
  };
  const result=await allocateFund(model,{...basis,pool:makePool(49)});
  const {decision}=result;
  expect(result.picks).toHaveLength(49);
  expect(decision).toMatchObject({outcome:'complete',plannedCash:300000,targetDay:'2026-12-10',candidateCodes:expect.any(Array)});
  expect(decision.batches.map(batch=>batch.input.cash)).toEqual([1000000,900000,800000]);
  expect(decision.batches.map(batch=>batch.input.candidates.length)).toEqual([24,24,1]);
  expect(decision.batches[2]).toMatchObject({model:'requested-model',prompt:'official strategy prompt',
    promptSha256:'prompt-hash',receipt:{id:'receipt-3',model:'served-model',tokens:123},input:{reserved:expect.arrayContaining([
      {code:'600000.SH',budget:100000,reason:'按共用账本预算'},
    ])}});
});

it('rejects duplicate or out of pool submissions and prevents cent rounding from overspending',async()=>{
  const pool=makePool(2);
  const reasons=await Promise.all([
    allocateFund(async()=>pool.map(()=>({code:pool[0]!.code,budget:0,reason:'重复代码'})),{...basis,pool}),
    allocateFund(async request=>request.candidates.map(candidate=>({code:candidate.code,budget:.015,reason:'先验证舍入'})),
      {...basis,pool,cash:.03}),
  ]);
  expect(reasons.map(reason=>reason.picks.length)).toEqual([0,0]);
  expect(reasons[0]!.failure).toMatch(/未获资格/);
  expect(reasons[1]!.failure).toMatch(/超出可用现金/);
  expect(reasons[1]!.decision.batches[0]!.proposed).toHaveLength(2);
});

it('aborts an overdue request and holds only the accepted budgets of preceding batches',async()=>{
  let aborted=false;
  const model:Planner=async (request,{signal})=>{
    if(request.batch.index===1)return request.candidates.map((candidate,i)=>({code:candidate.code,
      budget:i===0?2100:0,reason:'首批保留的合格选择'}));
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));},{once:true}));
  };
  const result=await allocateFund(model,{...basis,pool:makePool(25),phase:'opening',milliseconds:40});
  expect(aborted).toBe(true);
  expect(result).toMatchObject({failure:expect.stringContaining('超时'),decision:{outcome:'partial',plannedCash:2100}});
  expect(result.decision.batches[1]!.accepted).toEqual([]);
});

it('records a structured response failure separately from a failed request',async()=>{
  const run=(error:Error)=>allocateFund(async(_input,callbacks)=>{
    callbacks.onReceipt({id:'budget-attempt',model:'served-model',tokens:123});
    throw error;
  },{...basis,pool:makePool(1)});
  const formatted=await run(new AppError(502,'assessment_format','无效字段'));
  const failed=await run(new Error('网络失败'));
  expect(formatted).toMatchObject({picks:[],failure:'模型返回的分配格式无效',
    decision:{outcome:'rejected',batches:[{accepted:[],receipt:{id:'budget-attempt'}}]}});
  expect(failed).toMatchObject({picks:[],failure:'模型请求失败',decision:{outcome:'rejected'}});
});

it('shares the close deadline across minute polls and keeps the 25s opening cap',async()=>{
  vi.useFakeTimers();
  try{
    const delayed:Planner=async({candidates},{signal})=>new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>resolve(candidates.map(({code})=>({code,budget:100,reason:'测试'}))),67000);
      signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('late'));},{once:true});
    });
    const pending=allocateFund(delayed,{...basis,pool:makePool(25),milliseconds:120000});
    await vi.advanceTimersByTimeAsync(120001);
    const result=await pending;
    expect(result.decision.outcome).toBe('partial');
    expect(result.picks).toHaveLength(24);
    expect(result.decision.batches[1]?.failure).toMatch(/超时/);
    const opening=allocateFund(delayed,{...basis,phase:'opening',pool:makePool(1),milliseconds:120000});
    await vi.advanceTimersByTimeAsync(25001);
    expect((await opening).failure).toMatch(/超时/);
  }finally{vi.useRealTimers();}
});

it('rejects before fixed sizing and leaves no orders on invalid assessment',async()=>{
 const policy={maxSinglePct:10,maxTotalPct:20,maxPositions:2,fixedAllocationPct:10};
 const pool=makePool(2);
 const input={...basis,pool,assess:true,controls:{policy,blocked:[]}};
 const model:Planner=async({candidates})=>candidates.map(({code},i)=>({code,budget:i,reason:'证据判断'}));
 const result=await allocateFund(model,input);
 expect(result.picks.map(p=>p.budget)).toEqual([0,100000]);
 const invalid=await allocateFund(async request=>request.candidates.map(({code})=>({code,budget:200,reason:'越权'})),input);
 expect(invalid.failure).toContain('格式无效');
 expect(invalid.picks.filter(p=>p.budget)).toHaveLength(0);
});
