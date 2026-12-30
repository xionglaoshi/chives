import { expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WaveDay, WaveStock } from '../src/api/protocol.js';
import { fundCatalog } from '../src/strategies/catalog.js';
import { closeReview } from '../src/strategies/fund-review.js';
import type { FundDay } from '../src/strategies/fund.js';
import { fundOptimizationChanges, optimizationEvidence, reviewFundOptimization } from '../src/strategies/fund-optimization.js';
import { Store } from '../src/store/index.js';
import { ModelProviderStore } from '../src/settings/model-provider.js';
import { fundPackageDigest, fundPackageSchema } from '../src/bots/fund-package.js';
import { FundRevisionStore } from '../src/bots/fund-revisions.js';
import { expandLegacyFundPersona, expandLegacyFundReviewFocus, loadFundOperatingTexts } from '../src/bots/fund-operating-texts.js';

const source='已归档策略来源';
const code='600000.SH';
const dates=['2026-12-02','2026-12-03','2026-12-04','2026-12-07','2026-12-08','2026-12-09'];
const dayAt=(i:number):FundDay=>({
  date:dates[i]!,generated:dates[i]!,cash:100000,equity:1000000-i*10000,benchmark:4000+i,
  pending:[],positions:[],trades:[],omissions:[],gaps:[],snapshot:'board-sha',previous:'',evidence:[],review:[],
});
const board:WaveDay={
  date:dates[5]!,generated:'2026-12-09T16:00:00+08:00',version:'sector-v1',coverage:{valid:99,expected:100,status:'complete'},
  picks:[code],stocks:[{code,name:'样本股',round:1,events:['观察','可买入'],price:10,change:0.01,volumeRatio:1.6,gap:null,
    evidence:{source,sector:'银行',sectorPct:.9,stockPct:.95,breadth:.6,score:.9}}],
};
const repo=fileURLToPath(new URL('../../../', import.meta.url));
const spec=fundCatalog(repo);

it('covers 18 checks and uses each official strategy’s configured focus',()=>{
  expect(spec).toHaveLength(20);
  expect(new Set(spec.map(item=>item.reviewFocus?.title)).size).toBe(20);
  for(const item of spec){
    const value=closeReview(dayAt(5),board,[],item.id,'v1',item.reviewFocus);
    expect(value.checks).toHaveLength(18);
    expect(value.focus?.title).toBe(item.reviewFocus?.title);
  }
});

it('adds distinct cases to the 20 original fund personalities and preserves an edited version exactly',()=>{
  const templates=loadFundOperatingTexts(repo);
  const readbacks=spec.map(strategy=>{
    const template=templates[strategy.id]!;
    const sample=expandLegacyFundPersona('出厂人格。','出厂人格。',template);
    expect(sample.startsWith('出厂人格。\n')).toBe(true);
    expect(sample).toContain('## 我怎样核对自己的判断');
    expect(expandLegacyFundPersona('用户改写的人格。\n','出厂人格。',template)).toBe('用户改写的人格。\n');
    expect(expandLegacyFundPersona(sample,sample,undefined)).toBe(sample);
    return sample;
  });
  expect(new Set(readbacks).size).toBe(20);
});

it('links strategy evidence and its snapshot and only proposes independent research',()=>{
  const previous=dates.slice(0,-1).map((_,i)=>dayAt(i));
  const day=dayAt(5);
  for(const record of [...previous.slice(-2),day]){
    record.trades.push({code,name:'样本股',reason:'试算',signal:dates[0]!,side:'卖出',date:record.date,
      price:10,shares:100,cost:5,status:'部分成交',realizedPnl:-100,at:record.date});
  }
  day.positions.push({code,name:'样本股',shares:40000,cost:390000,close:10,factor:1,bought:dates[0]!,trend:'持仓'});
  const snapshot=structuredClone({day,previous,board});
  const review=closeReview(day,board,previous,'sector','sector-v1',spec.find(item=>item.id==='sector')?.reviewFocus,
    {industries:{[code]:'银行'},industrySource:source});
  expect(review.snapshot).toBe('board-sha');
  expect(review.focus?.observations[0]).toMatchObject({code,source,metrics:{'申万一级行业':'银行','行业内部广度':.6}});
  expect(review.checks.filter(check=>check.state==='触发').map(check=>check.label)).toEqual([
    '连续卖出亏损','回撤纪录','中证全指全收益对照','行业集中度',
  ]);
  expect(review.proposals.map(proposal=>proposal.status)).toEqual(['待独立回测','待独立回测']);
  expect({day,previous,board}).toEqual(snapshot);
  previous[4]!.closeReview=review;
  expect(closeReview(day,board,previous,'sector','sector-v1',undefined).proposals).toEqual([]);
});

it('keeps missing scans, dated benchmarks, industry and legacy costs unverified',()=>{
  const day=dayAt(5);
  delete day.benchmark;
  day.positions.push({code,name:'样本股',shares:100,cost:2000,close:10,factor:1,bought:dates[0]!,trend:'待核'});
  day.trades.push({code,name:'样本股',reason:'旧卖出',signal:dates[0]!,side:'卖出',date:day.date,
    price:10,shares:100,cost:5,status:'已成交',at:day.date});
  const review=closeReview(day,{...board,generated:'',coverage:{valid:0,expected:100,status:'missing'},stocks:[]},
    [],'dividend','v1',spec.find(item=>item.id==='dividend')?.reviewFocus);
  expect(review.checks.filter(check=>check.state==='待核').map(check=>check.label)).toEqual([
    '数据覆盖','策略快照','观察名单','买入信号','策略条件','持仓条件','机械退出','连续卖出亏损','中证全指全收益对照','行业集中度',
  ]);
  expect(review.proposals).toEqual([]);
});

it('runs each official strategy’s own review rule with snapshot evidence, cooldown, data gaps and pause',()=>{
  const templates=loadFundOperatingTexts(repo);
  const titles=new Set<string>();
  for(const item of spec){
    const focus=expandLegacyFundReviewFocus(item.reviewFocus,templates[item.id]);
    expect(focus.thinking?.rules).toHaveLength(1);
    const rule=focus.thinking!.rules[0]!;
    titles.add(rule.title);
    const boundary=rule.threshold*(rule.relativeTo?10:1);
    const metrics={[rule.metric]:boundary,...(rule.relativeTo?{[rule.relativeTo]:10}:{})};
    const row={...board.stocks[0]!,events:['观察','可买入','启动'],
      evidence:{score:1,mechanicalMetrics:metrics},
      ...(rule.metric==='volumeRatio'?{volumeRatio:boundary}:{}),
      ...(rule.metric==='ma10_count'?{main:{ma10_count:boundary} as WaveStock['main']}:{}),
    };
    const current=dayAt(5);
    current.positions.push({code,name:'样本',shares:100,cost:1000,close:10,factor:1,bought:dates[0]!,trend:'持仓',
      entry:{mechanicalMetrics:metrics}});
    const input={...board,stocks:[row]};
    const fired=closeReview(current,input,[],item.id,'test-version',focus);
    const id='rule_'+rule.id;
    expect(fired.thinking?.find(finding=>finding.id===id)).toMatchObject({codes:[code],snapshot:current.snapshot,title:rule.title});
    const previous={...dayAt(4),closeReview:fired};
    expect(closeReview(current,input,[previous],item.id,'test-version',focus).thinking?.map(finding=>finding.id)??[])
      .not.toContain(id);
    expect(closeReview(current,input,[previous],item.id,'new-version',focus).thinking?.map(finding=>finding.id))
      .toContain(id);
    const missing={...input,coverage:{...input.coverage,componentIssues:['缺少有效资料']}};
    expect(closeReview(current,missing,[],item.id,'test-version',focus).thinking?.map(finding=>finding.id))
      .toContain('common_data');
    expect(closeReview(current,missing,[],item.id,'test-version',focus).thinking?.map(finding=>finding.id)??[])
      .not.toContain(id);
    expect(closeReview(current,input,[],item.id,'test-version',focus,{thinkingEnabled:false}).thinking).toBeUndefined();
  }
  expect(titles.size).toBe(20);
});

it('bases autonomous review on a minimum of five independently settled days from the active version',()=>{
  const sample=dates.map((_,index)=>{
    const day=dayAt(index);
    day.closeReview=closeReview(day,{...board,date:day.date},[],'sector','current',undefined);
    return day;
  });
  sample[3]!.omissions.push({code,reason:'模拟信号不满足开盘保护条件'});
  const before=structuredClone(sample);
  const evidence=optimizationEvidence(sample,'current');
  expect(evidence).toMatchObject({from:dates[0],through:dates[5],evidence:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(evidence?.rows[0]?.signals).toEqual([1]);
  expect(sample).toEqual(before);
  sample[0]!.closeReview!.version='previous';
  sample[1]!.gaps.push('缺少收盘估值');
  expect(optimizationEvidence(sample,'current')).toBeUndefined();
});

it('uses metered model review to produce a sourced draft without sending the private guide or security identifiers',async()=>{
  const root=mkdtempSync(join(tmpdir(),'fund-review-proposal-'));
  const store=Store.open(root);
  const provider=new ModelProviderStore(store,root);
  const network=vi.fn(async (_endpoint:URL|string,init?:RequestInit)=>{
    const request=JSON.parse(String(init?.body));
    expect(request.messages[1].content).not.toContain(code);
    expect(request.messages[1].content).not.toContain('本机专属研究笔记');
    expect(JSON.parse(request.messages[1].content)).toMatchObject({reviewChecklist:'核对成交',strategy:{reviewFocus:{title:'55日突破与两倍ATR保护'}}});
    const result={finding:'依据信号复核观察窗口，下一次隔离回放验证触发差异。',edits:{nativeParameters:{watchFraction:.99}}};
    return Response.json({choices:[{message:{content:JSON.stringify(result)}}],usage:{prompt_tokens:15,completion_tokens:9}});
  });
  vi.stubGlobal('fetch',network);
  try{
    const turtle=spec.find(row=>row.id==='turtle')!;
    const pkg=fundPackageSchema.parse({
      format:1,id:turtle.botId,name:turtle.name,release:'1.0.0',portrait:'man-20',
      introduction:'我关注成交活跃且价格持续走强的股票，尝试赚趋势延续带来的收益。我会等收盘价格站上突破线，在信号和数据都核实后才买入。若价格跌回保护线以下，我按规则退出，复盘当时的价格和风险证据。',
      persona:turtle.persona,duties:'管理本机模拟账户',review:'核对成交',guide:'本机专属研究笔记',strategy:turtle,
    });
    const sample=dates.map((_,i)=>{
      const day=dayAt(i);
      day.closeReview=closeReview(day,{...board,date:day.date},[],'turtle','current',undefined);
      day.omissions.push({code,reason:'当前成交额较低'});
      return day;
    });
    const evidence=optimizationEvidence(sample,'current')!;
    provider.write({baseURL:'http://127.0.0.1:19999/v1',api:'openai-completions',model:'fixture-model',deepseekThinking:false},'fixture-key');
    const beforeCall=vi.fn(),onReceipt=vi.fn();
    const outcome=await reviewFundOptimization(provider,'fixture-model',pkg.id,pkg,evidence,{beforeCall,onReceipt});
    expect(beforeCall).toHaveBeenCalledOnce();
    expect(onReceipt).toHaveBeenCalledOnce();
    expect(network).toHaveBeenCalledOnce();
    const revisions=new FundRevisionStore(root,pkg);
    const {from,through,evidence:hash}=evidence;
    const proposal=revisions.propose({base:fundPackageDigest(pkg),reason:outcome.finding,
      changes:fundOptimizationChanges(pkg,outcome.edits!)},new Date('2026-12-09T12:00:00Z'),
      {kind:'settlement-review',from,through,evidence:hash});
    expect(proposal).toMatchObject({source:{kind:'settlement-review',evidence:hash},
      package:{strategy:{id:'turtle',executor:'turtle',nativeParameters:{watchFraction:.99}}}});
    expect(revisions.active()).toEqual(pkg);
    const dismissedAt=new Date('2026-12-09T13:00:00Z');
    const dismissed=revisions.dismiss(proposal.id,dismissedAt);
    const reopened=new FundRevisionStore(root,pkg);
    expect(reopened.drafts()).toEqual([]);
    expect(reopened.get(proposal.id)).toEqual(proposal);
    expect(reopened.dismiss(proposal.id,new Date('2026-12-10T13:00:00Z'))).toEqual(dismissed);
    expect(()=>reopened.approve(proposal.id,dismissedAt)).toThrow('提案已关闭');
    expect(reopened.active()).toEqual(pkg);
    const newDraft=reopened.propose({base:fundPackageDigest(pkg),reason:'用户调整说明口径',changes:{persona:'新解释方式'}},dismissedAt);
    reopened.approve(newDraft.id,dismissedAt);
    expect(new FundRevisionStore(root,pkg).dismiss(proposal.id,dismissedAt)).toEqual(dismissed);
  }finally{
    vi.unstubAllGlobals();
    store.close();
    rmSync(root,{recursive:true,force:true});
  }
});

it('reports the configured sector and passive overweight without creating a sale',()=>{
  const day=dayAt(5);
  day.positions.push({name:'样本',code,shares:10000,close:12,cost:90000,bought:dates[1]!,factor:1,trend:'',entry:{sector:'45'}});
  const review=closeReview(day,board,[],'sector','v1',undefined,{execution:{
    maxSinglePct:10,maxTotalPct:60,maxPositions:6,maxSectorPct:12}});
  expect(JSON.stringify(review.checks)).toContain('超限期间禁买');
  expect(JSON.stringify(review.checks)).toContain('申万一级行业');
  expect(day.pending).toEqual([]);
});
