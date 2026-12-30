import {Curve,type Pulse} from './FundDashboard';
import {useAllShare} from './useAllShare';

type Quote = {date:string; equity:number|null};
export function MarketCurve({name="Bot",curve,initial}:{name?:string;curve:readonly Quote[]; initial:number}){
  const ref=useAllShare();
  const rows=curve.filter(q=>initial>0&&Number.isFinite(Date.parse(q.date+'T00:00:00Z')));
  if(!rows.some(q=>q.equity!=null&&Number.isFinite(q.equity)))return <p>暂无净值记录</p>;
  let gap:Pulse['gap'];
  const start=ref?.index.get(rows[0]?.date??'');
  const series:Pulse['series']=rows.map((q,i)=>{
    const pos=ref?.index.get(q.date),prior=ref?.index.get(rows[i-1]?.date??'');
    if(ref&&prior!=null&&pos!=null&&pos>prior+1){
      gap={from:ref.dates[prior+1]!,to:ref.dates[pos-1]!,count:pos-prior-1,resume:q.date};
    }
    const offset=pos!=null&&start!=null?pos-start:i+(gap?.count??0);
    return [q.date,q.equity,ref?.prices.get(q.date)??null,null,0,offset];
  });
  return <div className="fd fd-dashboard public-fund-curve">
    <Curve bot={{name}} data={{series,initial,changes:[],...(gap?{gap}:{})}}/>
  </div>;
}
