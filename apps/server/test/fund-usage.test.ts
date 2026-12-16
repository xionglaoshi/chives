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
