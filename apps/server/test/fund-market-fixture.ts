import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import type {FundEntitlement,FundMarketOffer,FundPurchase} from '../src/bots/fund-market.js';

export class SimulatedFundPayments {
  private readonly db:DatabaseSync;
  constructor(path:string,private readonly offers:readonly FundMarketOffer[]){
    this.db=new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS balances (owner TEXT PRIMARY KEY, amount INTEGER NOT NULL CHECK(amount>=0));
      CREATE TABLE IF NOT EXISTS orders (request TEXT PRIMARY KEY, entitlement TEXT NOT NULL, returned INTEGER NOT NULL DEFAULT 0);
    `);
  }
  close(){this.db.close();}
  credit(owner:string,amount:number){this.transfer(owner,amount);}
  balance(owner:string){
    return Number(this.db.prepare('SELECT amount FROM balances WHERE owner=?').get(owner)?.amount??0);
  }
  private transfer(owner:string,amount:number){
    this.db.prepare('INSERT INTO balances(owner,amount) VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET amount=excluded.amount')
      .run(owner,this.balance(owner)+amount);
  }
  private transaction<T>(body:()=>T):T{
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=body();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  async purchase(input:FundPurchase,ownerId:string,now:Date):Promise<FundEntitlement>{
    return this.transaction(()=>{
      const previous=this.db.prepare('SELECT entitlement,returned FROM orders WHERE request=?').get(input.requestId);
      if(previous) {
        const row=JSON.parse(String(previous.entitlement)) as FundEntitlement;
        if(previous.returned||row.ownerId!==ownerId||row.offerId!==input.offerId||row.pricingVersion!==input.pricingVersion)
          throw Error('已退款或与原订单不符');
        return row;
      }
      const offer=this.offers.find(row=>row.offerId===input.offerId&&row.pricingVersion===input.pricingVersion);
      if(!offer||Date.parse(offer.expires)<=+now)throw Error('报价已失效');
      const {workId,releaseId,offerId,pricingVersion,source,rights,amount}=offer;
      if(this.balance(ownerId)<amount)throw Error('模拟币余额不足');
      const creatorAmount=Math.floor(amount*offer.creatorBps/10_000), platformAmount=amount-creatorAmount;
      const entitlement={orderId:randomUUID(),entitlementId:randomUUID(),requestId:input.requestId,
        workId,releaseId,offerId,pricingVersion,source,rights,ownerId,amount,creatorAmount,platformAmount};
      this.transfer(ownerId,-amount);
      this.transfer(source.publisherId,creatorAmount);
      this.transfer('simulated-platform',platformAmount);
      this.db.prepare('INSERT INTO orders(request,entitlement) VALUES(?,?)').run(input.requestId,JSON.stringify(entitlement));
      return entitlement;
    });
  }
  refund(requestId:string){
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT entitlement,returned FROM orders WHERE request=?').get(requestId);
      if(!row)throw Error('模拟订单不存在');
      if(row.returned)return;
      const purchase=JSON.parse(String(row.entitlement)) as FundEntitlement;
      this.transfer(purchase.source.publisherId,-purchase.creatorAmount);
      this.transfer('simulated-platform',-purchase.platformAmount);
      this.transfer(purchase.ownerId,purchase.amount);
      this.db.prepare('UPDATE orders SET returned=1 WHERE request=?').run(requestId);
    });
  }
}
