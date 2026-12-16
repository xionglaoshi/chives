import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Shanghai and Shenzhen closing advances, measured against the preceding tradable close. */
export function closingBreadth(database:string,day:string,at:Date) {
  const close=Date.parse(day+'T15:00:00+08:00');
  if(!(close<=+at))return undefined;
  let db:DatabaseSync|undefined;
  try{
    const available=statSync(database).mtime;
    if(available.getTime()>+at)return undefined;
    db=new DatabaseSync(database,{readOnly:true});
    const latest=db.prepare("SELECT value FROM meta WHERE key='last_update_date'").get()?.value;
    if(latest!==day)return undefined;
    const row=db.prepare(`WITH comparison AS (
      SELECT a.code,CASE WHEN a.volume>0 AND a.close>0 AND a.adj_factor>0
        AND b.volume>0 AND b.close>0 AND b.adj_factor>0
        THEN round(a.close,2)-round(b.close * b.adj_factor/a.adj_factor,2) ELSE NULL END AS change
      FROM securities AS s
      LEFT JOIN bars a ON a.code=s.code AND a.date=?
      LEFT JOIN bars b ON b.code=s.code AND b.date=(
        SELECT h.date FROM bars h WHERE h.code=s.code AND h.date<? AND h.volume>0 ORDER BY h.date DESC LIMIT 1)
      WHERE s.board IN ('sh_main','sz_main','star','chinext')
        AND (s.list_date IS NULL OR s.list_date<=?) AND (s.delist_date IS NULL OR s.delist_date>?)
    ) SELECT count(*) expected,count(change) covered,
      sum(CASE WHEN change>0 THEN 1 ELSE 0 END) up,
      sum(CASE WHEN change<0 THEN 1 ELSE 0 END) down,
      sum(CASE WHEN change=0 THEN 1 ELSE 0 END) flat FROM comparison`).get(day,day,day,day);
    if(!row)return undefined;
    const {expected,covered,up,down,flat}=row as {expected:number;covered:number;up:number;down:number;flat:number};
    if(expected<1||covered/expected<.95)return undefined;
    return {up,down,flat,upRatio:up+down>0?up/(up+down):null,expected,covered,
      asOf:new Date(close).toISOString(),availableAt:available.toISOString()};
  }catch{return undefined;}
  finally{db?.close();}
}
