import {z} from 'zod';
const n=z.number().finite(),i=n.int().nonnegative();
const label=z.string().min(1).max(100);
const id=z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/);
// Public research contains derived statistics, never executable viewer content or original bars.
export const fundStudySchema=z.strictObject({
  format:z.literal(1),primary:id,dates:z.array(z.iso.date()).min(2).max(1500),
  benchmarkCode:z.literal('H00985').optional(),benchmark:z.array(i).max(1500),symbols:z.array(z.tuple([label,label])).max(1000),
  trials:z.array(z.strictObject({id,nav:z.array(i).max(1500),
    fills:z.array(z.tuple([i,i,label,n,n.positive(),n.nonnegative(),n.int().min(-1)])).max(3000),
    pnl:z.array(z.tuple([i,n])).max(1000),locked:n.nullable()})).min(1).max(32),
  checks:z.array(z.tuple([id,label,n,n,n])).max(1000),
  qualified:z.array(z.tuple([i,i,i,i.nullable(),n,n,n])).max(5000),
  grids:z.array(z.strictObject({stage:label,left:z.array(label).max(10000),right:z.array(label).max(10000),
    rows:z.string().max(600000).regex(/^[0-9a-z]+$/)})).max(8)
}).superRefine((s,ctx)=>{
  const ids=new Set(s.trials.map(x=>x.id)),days=s.dates.length;
  const issue=()=>ctx.addIssue({code:'custom',message:'研究看板的日期、方案或摘要索引不一致'});
  if(ids.size!==s.trials.length||!ids.has(s.primary)||s.benchmark.length!==days||
    s.dates.some((d,j)=>j>0&&s.dates[j-1]!>=d)||s.checks.some(x=>!ids.has(x[0]))||
    s.qualified.some(x=>x[0]>=days||x[1]>=s.symbols.length))return issue();
  for(const t of s.trials){
    if(t.nav.length!==days||t.nav[0]!==1e6||t.fills.some(x=>x[0]>=days||x[1]>=s.symbols.length||x[6]>=x[0])||
       t.pnl.some(x=>x[0]>=s.symbols.length)||Math.abs(t.pnl.reduce((a,x)=>a+x[1],1e6)-t.nav.at(-1)!)>1+t.pnl.length*.005)return issue();
  }
  for(const g of s.grids){
    if(g.rows.length%12)return issue();
    for(let k=0;k<g.rows.length;k+=12)if(parseInt(g.rows.slice(k,k+3),36)>=g.left.length||
        parseInt(g.rows.slice(k+3,k+6),36)>=g.right.length)return issue();
  }
});
export type FundStudy=z.infer<typeof fundStudySchema>;
