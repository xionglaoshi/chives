import {z} from 'zod';
import type {DatabaseSync} from 'node:sqlite';
import {AppError} from '../errors.js';
import {createHash} from 'node:crypto';

const price=z.number().positive().max(1e7);
const snapshot=z.strictObject({
  date:z.iso.date(), time:z.string().regex(/^14:[3-5][0-9]:[0-5]\d$/),
  price,high:price,prevClose:price,volumeShares:z.number().int().positive(),
  amountYuan:z.number().positive().max(1e15),volumeRatio:z.number().nonnegative(),
  turnoverPct:z.number().nonnegative(),totalShares:z.number().int().positive(),
  indexPrice:price,indexPrevClose:price
});
const schema=z.strictObject({
  code:z.string().regex(/^(60\d{4}\.SH|00\d{4}\.SZ)$/),source:z.string().trim().min(1).max(100),
  benchmark:z.string().trim().min(1).max(32),
  history:z.array(z.strictObject({date:z.iso.date(),close:price,limitUp:price})).min(20).max(51),
  snapshots:z.array(snapshot).min(1).max(2500)
});
type Point=z.infer<typeof snapshot>;
function invalid(message:string):never{throw new AppError(422,'idea_intraday',message);}

export function loadOvernight(raw:string,code:string,days:string[],db:DatabaseSync){
  let value:unknown;
  try{value=JSON.parse(raw);}catch{invalid('分时文件须为 UTF-8 JSON。');}
  // Give the timing error priority even for a partial quote export.
  const times=z.object({snapshots:z.array(z.object({time:z.string()})).max(2500)}).safeParse(value);
  if(times.success&&times.data.snapshots.some(p=>!/^14:[3-5][0-9]:[0-5]\d$/.test(p.time)))
    invalid('需要北京时间 14:30:00 至 14:59:59 的尾盘快照，不能用早盘或收盘数据替代。');
  const result=schema.safeParse(value);
  if(!result.success)invalid('分时资料格式有误，请检查 '+(result.error.issues[0]?.path.join('.')||'文件字段')+'。');
  const data=result.data;
  if(code!==data.code)invalid('文件股票代码与查询标的不一致。');
  const history=new Map<string,boolean>();
  const actual=db.prepare('SELECT close FROM bars WHERE code=? AND date=? AND volume>0');
  for(const h of data.history){
    const bar=actual.get(code,h.date);
    if(h.date>=days.at(-1)!||history.has(h.date)||!bar||Math.abs(Number(bar.close)-h.close)>0.00001||h.close>h.limitUp)
      invalid(h.date+' 涨停记录重复、越界或与本机不复权收盘价不符。');
    history.set(h.date,h.close===h.limitUp);
  }
  const bounds=db.prepare('SELECT low,high FROM bars WHERE code=? AND date=? AND volume>0');
  const byDay=new Map<string,Point[]>();
  let last='';
  for(const p of data.snapshots){
    const stamp=p.date+' '+p.time;
    if(!days.includes(p.date)||stamp<=last)invalid(stamp+' 超出研究范围、重复或次序错误。');
    const prices=bounds.get(code,p.date);
    if(!prices||p.price<Number(prices.low)-1e-7||p.high>Number(prices.high)+1e-7)
      invalid(stamp+' 无有效日线或快照价格超出当天不复权区间。');
    const points=byDay.get(p.date)??[],prior=points.at(-1);
    if(p.high<p.price||p.amountYuan/p.volumeShares>p.high+0.01||prior&&(
      p.prevClose!==prior.prevClose||p.totalShares!==prior.totalShares||p.indexPrevClose!==prior.indexPrevClose||
      p.high<prior.high||p.volumeShares<prior.volumeShares||p.amountYuan<prior.amountYuan||
      ((p.volumeShares===prior.volumeShares)!==(p.amountYuan===prior.amountYuan))))
      invalid(stamp+' 累计量价、日高或基准字段冲突。');
    points.push(p);byDay.set(p.date,points);last=stamp;
  }
  const preceding=db.prepare('SELECT date FROM calendar WHERE date<? ORDER BY date DESC LIMIT 20');
  const inspect=(day:string)=>{
    const points=byDay.get(day);
    if(!points)return {status:'未导入当日尾盘快照'};
    const prev=preceding.all(day).map(r=>String(r.date));
    if(prev.length!==20||prev.some(d=>!history.has(d)))return {status:'缺前 20 个交易日的涨停证据'};
    if(!prev.some(d=>history.get(d)))return {status:'前 20 个交易日没有收盘涨停'};
    let high=0,armed=false,lastTime=0;
    for(const p of points){
      const mean=p.amountYuan/p.volumeShares;
      const time=Number(p.time.slice(3,5))*60+Number(p.time.slice(6));
      if(time-lastTime>60)armed=false;
      lastTime=time;
      const fresh=high>0&&p.high>high&&p.price===p.high;
      if(p.high>high)armed=fresh;
      high=p.high;
      if(p.price<mean){armed=false;continue;}
      if(!armed||fresh||p.price>=high||p.price>mean+0.01)continue;
      const cap=p.price*p.totalShares/1e8;
      if(p.price*100<p.prevClose*103-1e-7||p.price*100>p.prevClose*105+1e-7||
        p.volumeRatio<1||p.turnoverPct<5||p.turnoverPct>10||cap<50||cap>200||
        p.price/p.prevClose<=p.indexPrice/p.indexPrevClose)continue;
      return {status:'满足快照观察条件，未核实成交',time:p.time,price:p.price,vwap:Number(mean.toFixed(4)),cap:Number(cap.toFixed(2))};
    }
    return {status:'已查 '+points.length+' 个快照，未观察到完整信号'};
  };
  return {inspect,digest:createHash('sha256').update(raw).digest('hex'),benchmark:data.benchmark};
}
