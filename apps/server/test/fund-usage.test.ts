import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {FundUsage} from '../src/settings/fund-usage.js';
import {RadarQuotes} from '../src/watches/quotes.js';

const at=new Date('2026-12-10T01:30:00Z');
const context=(instanceId:string,taskId:string)=>({instanceId,revisionId:'v1',taskId});

it('limits actual model attempts by instance and records the provider receipt once',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const usage=new FundUsage(db);
    const first=context('first','task-1'),second=context('second','task-2');
    usage.saveBudget(first.instanceId,{enabled:true,dailyCalls:2,monthlyCalls:2});
    const a=usage.reserveModel(first,at);
    const receipt={id:'provider-1',model:'model-a',tokens:123};
    usage.finishModel(a,receipt);
    usage.finishModel(a,receipt);
    const duplicate=usage.reserveModel(first,at);
    usage.finishModel(duplicate,receipt);
    expect(usage.summary(first.instanceId,at)).toMatchObject({
      calls:{daily:1,monthly:1},events:[{quantity:123,status:'known',unit:'token'}],estimatedFee:null,
    });
    const missing=usage.reserveModel(first,at);
    usage.finishModel(missing);
    expect(()=>usage.reserveModel(first,at)).toThrow('预算');
    expect(()=>usage.reserveModel(first,new Date('2026-12-11T01:30:00Z'))).toThrow('预算');
    expect(usage.summary(first.instanceId,at).events).toContainEqual(expect.objectContaining({status:'unknown',quantity:null}));
    expect(()=>usage.reserveModel(second,at)).not.toThrow();
    expect(()=>usage.reserveModel(first,new Date('2027-01-01T00:00:00Z'))).not.toThrow();
  }finally{db.close();}
});

it('records a shared quote provider batch once while retaining all beneficiaries, including cache reuse',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const usage=new FundUsage(db);
    const fetch=vi.fn(async(codes:string[])=>({data:{quotes:codes.map(code=>({
      code,price:10,quote_time:at.toISOString(),change_pct:0,volume_ratio:1,
    }))}}));
    const radar=new RadarQuotes(fetch,()=>at,undefined,undefined,
      (read,beneficiaries)=>usage.recordQuotes(read.id,read.at,beneficiaries,read.available));
    const first=context('a','1'),second=context('b','2'),third=context('c','3');
    await Promise.all([radar.get(['600000.SH'],'observe',first),radar.get(['600000.SH'],'observe',second)]);
    await radar.get(['600000.SH'],'observe',third);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT SUM(quantity) n FROM fund_usage_event WHERE service='quote'").get()?.n).toBe(1);
    for(const member of [first,second,third])
      expect(usage.summary(member.instanceId,at).events).toMatchObject([{quantity:1,service:'quote',taskId:member.taskId}]);
    expect(new Set([first,second,third].map(member=>usage.summary(member.instanceId,at).events[0]?.usageId)).size).toBe(1);
  }finally{db.close();}
});

it('市场只读30个完整北京时间自然日，去重共享任务并保留缺失用量',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  const usage=new FundUsage(db),first=context('instance','task'),now=new Date('2026-12-16T01:00:00Z');
  expect(usage.marketSummary('instance',now)).toBeNull();
  for(const stamp of ['2026-11-15T15:59:59Z','2026-11-15T16:00:00Z','2026-12-15T16:00:00Z']){
   const key=usage.reserveModel(first,new Date(stamp));
   usage.finishModel(key,{id:stamp,model:'private',tokens:100});
  }
  usage.finishModel(usage.reserveModel(first,at));
  usage.recordQuotes('q',at,[first,context('instance','second')],true);
  usage.recordShared('s',at,[first],true,'strategy-scan');
  expect(usage.marketSummary('instance',now)).toEqual({from:'2026-11-16',through:'2026-12-15',
   calls:2,measured:1,tokens:100,quotes:1,scans:1});
  expect(usage.marketSummary('other',now)).toBeNull();
 }finally{db.close();}
});

it('does not burn a weekly review when the global or individual allowance prevents a call',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const usage=new FundUsage(db);
    const denied={at:at.toISOString(),message:'fund_usage_budget'};
    const allowed={enabled:true,dailyCalls:1,monthlyCalls:null};
    usage.saveBudget('*',{...allowed,dailyCalls:0});
    expect(usage.reviewDue('a',at)).toBe(false);
    usage.saveBudget('*',allowed);
    usage.saveBudget('a',{...allowed,enabled:false});
    expect(usage.reviewDue('a',at,denied)).toBe(false);
    usage.saveBudget('a',allowed);
    expect(usage.reviewDue('a',at,denied)).toBe(true);
    usage.reserveModel(context('b','concurrent'),at);
    expect(()=>usage.reserveModel(context('a','review'),at)).toThrow('预算');
    expect(usage.modelCalls('a',at).daily).toBe(0);
    expect(usage.reviewDue('a',new Date(+at+86400000),denied)).toBe(true);
    const actual={at:at.toISOString()};
    expect(usage.reviewDue('a',new Date(+at+7*86400000-1),actual)).toBe(false);
    expect(usage.reviewDue('a',new Date(+at+7*86400000),actual)).toBe(true);
  }finally{db.close();}
});

it('separates model receipts, redacts private labels and keeps unknown usage distinct from zero',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const usage=new FundUsage(db);
    function add(model:string,tokens:number|null,i:number){
      const id=usage.reserveModel(context('bot','task-'+i),new Date(+at+i));
      usage.finishModel(id,{id:'event-'+i,model,tokens});
    }
    add('example',0,0);add('example',null,1);add('sk-private',9,2);add('Claude Code',15,3);
    expect(usage.publication('bot')).toEqual({model:'Claude Code',modelTokens:24,modelUsage:[
      {model:'Claude Code',calls:1,measured:1,tokens:15},
      {model:'未标明',calls:1,measured:1,tokens:9},
      {model:'example',calls:2,measured:1,tokens:0}]});
    for(let i=4;i<40;i++)add('model-'+i,1,i);
    const data=usage.publication('bot');
    expect(data.modelUsage).toHaveLength(32);
    expect(data.modelUsage.reduce((s,g)=>s+(g.tokens??0),0)).toBe(60);
    expect(usage.publication('other').modelUsage).toEqual([]);
  }finally{db.close();}
});

it('recovers interrupted model calls once, preserves limits and accepts a late receipt',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const usage=new FundUsage(db);
    usage.saveBudget('*',{enabled:true,dailyCalls:1,monthlyCalls:2});
    const key=usage.reserveModel(context('a','interrupted'),at,'CodeBuddy CLI');
    expect(usage.publication('a').modelUsage).toEqual([]);
    const restarted=new FundUsage(db);
    expect(restarted.recoverInterruptedModels()).toBe(1);
    expect(restarted.recoverInterruptedModels()).toBe(0);
    expect(restarted.publication('a')).toEqual({model:'CodeBuddy CLI',modelTokens:null,
      modelUsage:[{model:'CodeBuddy CLI',calls:1,measured:0,tokens:null}]});
    expect(restarted.summary('a',at)).toMatchObject({calls:{daily:1,monthly:1},
      events:[{status:'unknown',quantity:null}]});
    expect(()=>restarted.reserveModel(context('b','blocked'),at)).toThrow('预算');
    const receipt={id:'late',model:'confirmed-model',tokens:53};
    restarted.finishModel(key,receipt);
    restarted.finishModel(key,receipt);
    expect(restarted.recoverInterruptedModels()).toBe(0);
    expect(restarted.publication('a')).toEqual({model:'confirmed-model',modelTokens:53,
      modelUsage:[{model:'confirmed-model',calls:1,measured:1,tokens:53}]});
    expect(restarted.modelCalls('*',at)).toEqual({daily:1,monthly:1});
    expect(restarted.publication('b').modelUsage).toEqual([]);
  }finally{db.close();}
});
