import {Curve,type Pulse} from './FundDashboard';
import {useAllShare} from './useAllShare';

export type MarketPoint={date:string;equity:number|null;benchmark?:number|null;weight?:number|null;count?:number};
export function MarketCurve({name="Bot",curve,initial,changes=[],gap:reportedGap}:{
  name?:string;curve:readonly MarketPoint[];initial:number;changes?:string[];gap?:Pulse['gap'];
}){
  const ref=useAllShare();
  const rows=curve.filter(q=>initial>0&&Number.isFinite(Date.parse(q.date+'T00:00:00Z')));
  if(!rows.some(q=>q.equity!=null&&Number.isFinite(q.equity)))return <p>暂无净值记录</p>;
  const exposure=rows.some(q=>q.count!=null);
  let gap=reportedGap;
  const start=ref?.index.get(rows[0]?.date??'');
  const series:Pulse['series']=rows.map((q,i)=>{
    const pos=ref?.index.get(q.date),prior=ref?.index.get(rows[i-1]?.date??'');
    if(!exposure&&ref&&prior!=null&&pos!=null&&pos>prior+1){
      gap={from:ref.dates[prior+1]!,to:ref.dates[pos-1]!,count:pos-prior-1,resume:q.date};
    }
    const offset=!exposure&&pos!=null&&start!=null?pos-start:i+(gap&&q.date>gap.to?gap.count:0);
    const benchmark='benchmark' in q?q.benchmark:ref?.prices.get(q.date);
    return [q.date,q.equity,benchmark??null,q.weight??null,q.count??null,offset];
  });
  return <div className="fd fd-dashboard public-fund-curve">
    <Curve exposure={exposure} bot={{name}} data={{series,initial,changes,...(gap?{gap}:{})}}/>
    {!exposure&&<p className="fd-fine">该版本未上报历史仓位。</p>}
  </div>;
}
