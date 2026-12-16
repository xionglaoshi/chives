import {createHash} from 'node:crypto';
import type {FundDay} from './fund.js';

export type FundScope={kind:'personal'}|{kind:'season';seasonId:string;entryId:string};

export function fundPerformanceEvidence(input:{
  accountId:string;initial:number;scope:FundScope;days:readonly FundDay[];
}){
  const dayRows=input.days.map(day=>{
    const filled=day.trades.filter(row=>row.shares>0&&row.price!==null);
    return {
      date:day.date,
      ruleVersion:day.closeReview?.version??null,
      generated:day.generated||null,
      snapshot:day.snapshot||null,
      cash:day.cash,
      equity:day.equity,
      benchmark:day.benchmark??null,
      fees:Math.round(filled.reduce((sum,row)=>sum+row.cost,0)*100)/100,
      filled:filled.length,
      trades:day.trades.map(row=>({
        code:row.code,side:row.side,at:row.at,signal:row.signal,quantity:row.shares,
        price:row.price,status:row.status,fees:row.cost,gross:row.matching?.gross??null,
        decisionId:row.decisionId??null,quoteAt:row.quote?.quote_time??null,
        ...(row.ruleVersion?{ruleVersion:row.ruleVersion}:{}),
        ...(row.ruleSnapshot?{ruleSnapshot:row.ruleSnapshot}:{}),
      })),
      actionCash:Math.round((day.corporateActions??[]).filter(action=>action.stage==='paid')
        .reduce((sum,action)=>sum+action.amount,0)*100)/100,
      gaps:[...day.gaps],
    };
  });
  const segments:{version:string|null;start:string;end:string;days:number;openingEquity:number|null;
    closingEquity:number|null;returnPct:number|null;missing:number}[]=[];
  for(const [index,row] of dayRows.entries()){
    const incomplete=row.equity===null||row.gaps.length>0;
    const last=segments.at(-1);
    if(last&&last.version===row.ruleVersion){
      last.end=row.date;
      last.days++;
      last.missing+=Number(incomplete);
      last.closingEquity=row.equity;
      last.returnPct=percentage(last);
    }else{
      const previous=dayRows[index-1];
      const openingEquity=previous?(previous.gaps.length?null:previous.equity):input.initial;
      const segment={version:row.ruleVersion,start:row.date,end:row.date,days:1,openingEquity,
        closingEquity:row.equity,returnPct:null as number|null,missing:Number(incomplete)};
      segment.returnPct=percentage(segment);
      segments.push(segment);
    }
  }
  const body={schema:1,accountId:input.accountId,scope:input.scope,initial:input.initial,
    currency:'CNY',verification:'local-unverified',days:dayRows,segments} as const;
  return {...body,contentSha256:createHash('sha256').update(JSON.stringify(body)).digest('hex')};
}

function percentage(row:{version:string|null;missing:number;openingEquity:number|null;closingEquity:number|null}){
  if(!row.version||row.missing||!row.openingEquity||row.closingEquity===null)return null;
  return (row.closingEquity/row.openingEquity-1)*100;
}
