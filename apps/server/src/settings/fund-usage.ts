import {publicModel} from '../harness/host-reply.js';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {AppError} from '../errors.js';
import type {ModelCallReceipt} from './billing.js';

export const fundUsageBudget=z.strictObject({
  enabled:z.boolean(),
  dailyCalls:z.number().int().min(0).max(1_000_000).nullable(),
  monthlyCalls:z.number().int().min(0).max(1_000_000).nullable(),
});
type Budget=z.infer<typeof fundUsageBudget>;
export type FundUsageContext={instanceId:string;revisionId:string;taskId:string};

function periods(at:Date){
  const day=new Date(+at+8*3_600_000).toISOString().slice(0,10);
  return {day,month:day.slice(0,7)};
}

export class FundUsage {
  constructor(private readonly db:DatabaseSync){
    db.exec(`
      CREATE TABLE IF NOT EXISTS fund_usage_budget (
        instance_id TEXT PRIMARY KEY, value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS fund_usage_event (
        usage_id TEXT PRIMARY KEY, service TEXT NOT NULL, trigger TEXT NOT NULL,
        at TEXT NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL,
        unit TEXT NOT NULL, quantity INTEGER, status TEXT NOT NULL, pricing_version TEXT,
        provider_receipt_id TEXT UNIQUE, provider TEXT
      );
      CREATE TABLE IF NOT EXISTS fund_usage_beneficiary (
        usage_id TEXT NOT NULL REFERENCES fund_usage_event(usage_id),
        instance_id TEXT NOT NULL, revision_id TEXT NOT NULL, task_id TEXT NOT NULL,
        PRIMARY KEY(usage_id,instance_id,revision_id,task_id)
      );
      CREATE INDEX IF NOT EXISTS fund_usage_instance ON fund_usage_beneficiary(instance_id,usage_id);
    `);
  }

  budget(id:string):Budget {
    const row=this.db.prepare('SELECT value FROM fund_usage_budget WHERE instance_id=?').get(id);
    return row?fundUsageBudget.parse(JSON.parse(String(row.value))):{enabled:true,dailyCalls:null,monthlyCalls:null};
  }

  saveBudget(id:string,raw:unknown):Budget {
    const value=fundUsageBudget.parse(raw);
    this.db.prepare(`INSERT INTO fund_usage_budget VALUES (?,?)
      ON CONFLICT(instance_id) DO UPDATE SET value=excluded.value`).run(id,JSON.stringify(value));
    return value;
  }

  private insert(id:string,service:'model'|'quote'|'strategy-scan',at:Date) {
    const {day,month}=periods(at);
    this.db.prepare(`INSERT INTO fund_usage_event(usage_id,service,trigger,at,day,month,unit,status)
      VALUES(?,?,?,?,?,?,?,?)`).run(id,service,service==='quote'?'shared-radar':service==='strategy-scan'?'shared-strategy-scan':'fund-operations',
        at.toISOString(),day,month,service==='model'?'token':'request','pending');
  }
  private addBeneficiary(id:string,context:FundUsageContext){
    this.db.prepare('INSERT OR IGNORE INTO fund_usage_beneficiary VALUES(?,?,?,?)')
      .run(id,context.instanceId,context.revisionId,context.taskId);
  }

  modelCalls(id:string,at:Date){
    const {day,month}=periods(at);
    const row=this.db.prepare(`SELECT COUNT(DISTINCT CASE WHEN e.day=? THEN e.usage_id END) daily,
      COUNT(DISTINCT e.usage_id) monthly FROM fund_usage_event e
      JOIN fund_usage_beneficiary b ON b.usage_id=e.usage_id
      WHERE e.month=? AND e.service='model' AND (?='*' OR b.instance_id=?)`).get(day,month,id,id);
    return {daily:Number(row?.daily??0),monthly:Number(row?.monthly??0)};
  }

  canReserveModel(id:string,at:Date){
    for(const instanceId of ['*',id]){
      const budget=this.budget(instanceId);
      if(!budget.enabled)return false;
      if(budget.dailyCalls===null&&budget.monthlyCalls===null)continue;
      const used=this.modelCalls(instanceId,at);
      if((budget.dailyCalls!==null&&used.daily>=budget.dailyCalls)||
          (budget.monthlyCalls!==null&&used.monthly>=budget.monthlyCalls))return false;
    }
    return true;
  }

  reviewDue(id:string,at:Date,prior?:{at:string;message?:string}){
    // Older installations recorded denied requests as failed weekly reviews.
    if(prior&&prior.message!=='fund_usage_budget'&&+at-Date.parse(prior.at)<7*86_400_000)return false;
    return this.canReserveModel(id,at);
  }

  // Only the new workbench owner invokes this before starting any scheduled tasks.
  recoverInterruptedModels(){
    return this.db.prepare(`UPDATE fund_usage_event SET status='unknown'
      WHERE service='model' AND status='pending' AND provider_receipt_id IS NULL`).run().changes;
  }

  reserveModel(context:FundUsageContext,at:Date,host?:string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if(!this.canReserveModel(context.instanceId,at))
        throw new AppError(429,'fund_usage_budget','基金 Bot 模型调用预算已停用或用尽，跳过本次自动调用');
      const id=randomUUID();
      this.insert(id,'model',at);
      if(host)this.db.prepare('UPDATE fund_usage_event SET provider=? WHERE usage_id=?').run(host,id);
      this.addBeneficiary(id,context);
      this.db.exec('COMMIT');
      return id;
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
  }

  finishModel(id:string,receipt?:ModelCallReceipt){
    if(!receipt){
      this.db.prepare("UPDATE fund_usage_event SET status='unknown' WHERE usage_id=? AND status='pending'").run(id);
      return;
    }
    const prior=this.db.prepare('SELECT usage_id FROM fund_usage_event WHERE provider_receipt_id=?').get(receipt.id);
    if(prior&&prior.usage_id!==id){
      this.db.prepare("DELETE FROM fund_usage_beneficiary WHERE usage_id=? AND EXISTS(SELECT 1 FROM fund_usage_event WHERE usage_id=? AND status IN ('pending','unknown') AND provider_receipt_id IS NULL)").run(id,id);
      this.db.prepare("DELETE FROM fund_usage_event WHERE usage_id=? AND status IN ('pending','unknown') AND provider_receipt_id IS NULL").run(id);
      return;
    }
    this.db.prepare(`UPDATE fund_usage_event SET provider_receipt_id=?,provider=?,quantity=?,status=?
      WHERE usage_id=? AND service='model' AND status IN ('pending','unknown')`).run(
      receipt.id,receipt.model,receipt.tokens,receipt.tokens===null?'unknown':'known',id);
  }

  recordQuotes(id:string,at:Date,contexts:readonly FundUsageContext[],available:boolean){
    this.recordShared(id,at,contexts,available,'quote');
  }

  recordShared(id:string,at:Date,contexts:readonly FundUsageContext[],available:boolean,service:'quote'|'strategy-scan'){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(!this.db.prepare('SELECT 1 FROM fund_usage_event WHERE usage_id=?').get(id)){
        this.insert(id,service,at);
        this.db.prepare('UPDATE fund_usage_event SET quantity=1,status=? WHERE usage_id=?')
          .run(available?'known':'unavailable',id);
      }
      for(const context of contexts)this.addBeneficiary(id,context);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  marketSummary(id:string,at:Date){
    const from=periods(new Date(+at-30*86400000)).day,through=periods(new Date(+at-86400000)).day;
    const row=this.db.prepare(`SELECT COUNT(*) events,
      COUNT(CASE WHEN service='model' THEN 1 END) calls,
      COUNT(CASE WHEN service='model' AND status='known' AND quantity IS NOT NULL THEN 1 END) measured,
      SUM(CASE WHEN service='model' AND status='known' THEN quantity END) tokens,
      COUNT(CASE WHEN service='quote' THEN 1 END) quotes,
      COUNT(CASE WHEN service='strategy-scan' THEN 1 END) scans
      FROM fund_usage_event WHERE day BETWEEN ? AND ? AND usage_id IN
        (SELECT usage_id FROM fund_usage_beneficiary WHERE instance_id=?)`).get(from,through,id);
    if(!row?.events)return null;
    return {from,through,calls:Number(row.calls),measured:Number(row.measured),
      tokens:row.tokens===null?null:Number(row.tokens),quotes:Number(row.quotes),scans:Number(row.scans)};
  }

  publication(id:string) {
    const rows=this.db.prepare(`SELECT provider,COUNT(*) calls,COUNT(quantity) measured,SUM(quantity) tokens,
      MAX(at) recent FROM fund_usage_event WHERE service='model' AND status!='pending'
      AND usage_id IN (SELECT usage_id FROM fund_usage_beneficiary WHERE instance_id=?)
      GROUP BY provider ORDER BY recent DESC,MAX(rowid) DESC`).all(id);
    const groups=new Map<string,{model:string;calls:number;measured:number;tokens:number|null}>();
    let model:string|null=null,modelTokens:number|null=null;
    for(const row of rows){
      const raw=String(row.provider??'');
      const labels=raw.split(' + ');
      const label=['豆包','通用 MCP','Claude Code','DeepSeek Harness','CodeBuddy CLI'].includes(raw)||
        (labels.length<=2&&labels.every(v=>publicModel(v)))?raw:'未标明';
      if(label!=='未标明')model??=label;
      const name=groups.size>=31&&!groups.has(label)?'其他模型或宿主':label;
      const group=groups.get(name)??{model:name,calls:0,measured:0,tokens:null};
      group.calls+=Number(row.calls);
      group.measured+=Number(row.measured);
      if(row.tokens!==null){
        group.tokens=(group.tokens??0)+Number(row.tokens);
        modelTokens=(modelTokens??0)+Number(row.tokens);
      }
      groups.set(name,group);
    }
    return {model,modelTokens,modelUsage:[...groups.values()]};
  }

  summary(id:string,at:Date){
    const calls=this.modelCalls(id,at);
    const events=this.db.prepare(`SELECT DISTINCT e.usage_id AS usageId,e.service,e.trigger,e.at,e.unit,
      e.quantity,e.status,e.pricing_version AS pricingVersion,b.task_id AS taskId,b.revision_id AS revisionId
      FROM fund_usage_event e JOIN fund_usage_beneficiary b ON b.usage_id=e.usage_id
      WHERE b.instance_id=? ORDER BY e.at DESC LIMIT 100`).all(id);
    return {budget:this.budget(id),calls,events,estimatedFee:null};
  }
}
