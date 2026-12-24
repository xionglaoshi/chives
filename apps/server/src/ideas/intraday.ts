import {loadOvernight} from './overnight.js';
import {DatabaseSync} from 'node:sqlite';
import {AppError} from '../errors.js';
import {openingSnapshots,readOpeningEvidence} from '../strategies/opening-evidence.js';
import {originalOpeningSource,verifiedBook} from '../strategies/fund-execution.js';

export async function auditOvernight(daily:string,archive:string|undefined,through:string,code:string,start:string,end:string,raw?:string){
  if(!archive||!through||start>end||end>through)throw new AppError(422,'idea_span','请选本机已收盘的日期范围。');
  const db=new DatabaseSync(daily,{readOnly:true});
  try{
    const days=db.prepare('SELECT date FROM calendar WHERE date BETWEEN ? AND ? ORDER BY date LIMIT 32').all(start,end);
    if(!days.length||days.length>31)throw new AppError(422,'idea_span','请选择 1 至 31 个交易日。');
    const incoming=raw===undefined?undefined:loadOvernight(raw,code,days.map(r=>String(r.date)),db);
    const next=db.prepare('SELECT min(date) AS day FROM calendar WHERE date>? AND date<=?');
    const bar=db.prepare('SELECT 1 AS ok FROM bars WHERE code=? AND date=? AND volume>0 AND close>0');
    const pairs=[];
    for(const row of days){
      await new Promise<void>(done=>setImmediate(done));
      const day=String(row.date);
      const exit=String(next.get(day,through)?.day??'');
      let frames=0,bids=0,first='',last='',issue='';
      if(!exit)issue='次日尚未收盘或不在日历中';
      else try{
        const records=readOpeningEvidence(archive,exit)?.filter(r=>r.source===originalOpeningSource)??[];
        const times=new Set<string>();
        for(const frame of openingSnapshots(exit,records)){
          for(const q of frame.quotes){
            if(q.code!==code||times.has(q.quote_time))continue;
            const book=verifiedBook(q);
            if(!book)continue;
            times.add(q.quote_time);
            frames++;
            if(book.bids.some(b=>b.price>0&&b.shares>0))bids++;
            const stamp=new Date(Date.parse(q.quote_time)+28800000).toISOString().slice(11,19);
            if(!first||stamp<first)first=stamp;
            if(stamp>last)last=stamp;
          }
        }
        if(!records.length)issue='未存当日开盘盘口';
        else if(!frames)issue='无该股有效盘口';
        else if(!bids)issue='未见有效买盘';
      }catch{frames=bids=0;first=last='';issue='开盘存档校验失败';}
      pairs.push({day,entry:incoming?.inspect(day),daily:!!bar.get(code,day),exit,frames,bids,first,last,issue});
    }
    return {code,pairs,digest:incoming?.digest,benchmark:incoming?.benchmark};
  }finally{db.close();}
}
