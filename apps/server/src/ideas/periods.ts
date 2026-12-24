type Event={date:string;change:number|null;exit?:string};
export function periods(events:Event[],published:string|undefined,imported:string,locked:string){
 const publication=published?Date.parse(published):NaN;
 const labels=['发布前','发布后、导入前','导入后、锁定前','锁定后历史重算','发布时间未知','横跨分段'];
 const bucket=(time:number)=>time>=Date.parse(locked)?3:time>=Date.parse(imported)?2:
   !Number.isFinite(publication)?4:time>=publication?1:0;
 const result=labels.map(label=>({label,count:0,valid:0,sum:0}));
 for(const e of events){
   const index=bucket(Date.parse(e.date+'T15:00:00+08:00'));
   const boundary=e.exit&&bucket(Date.parse(e.exit+'T15:00:00+08:00'))!==index;
   const g=result[boundary?5:index]!;
   g.count++;
   if(e.change!=null&&!boundary){g.valid++;g.sum+=e.change;}
 }
 return result.filter(g=>g.count).map(({label,count,valid,sum})=>({label,count,valid,average:valid?sum/valid:null}));
}
