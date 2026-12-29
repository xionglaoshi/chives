// Host-side research uses the same validator, calendar, reducer and report as the creation studio.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {overnightExample,minuteExecution,intradayRule} from '../apps/server/dist/api/intraday.js';
import {minuteCoverage,minuteRoot,sha} from '../apps/server/dist/strategies/minute-tape.js';
import {minuteReview} from '../apps/server/dist/strategies/minute-shadow.js';
import {runMinuteStudy} from '../apps/server/dist/strategies/minute-replay.js';
import {rulesText,sampleAllocation} from '../apps/server/dist/bots/minute-workshop.js';
import {board} from '../apps/server/dist/ideas/strategy-reports.js';
import {metrics} from '../apps/server/dist/bots/studio-results.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const {values}=parseArgs({options:{through:{type:'string'},plans:{type:'string'},years:{type:'string',default:'3'},
  output:{type:'string'},paths:{type:'string',default:'128'},seed:{type:'string'},books:{type:'string'},
  'require-books':{type:'boolean'},'allow-estimates':{type:'boolean'},check:{type:'boolean'},compare:{type:'boolean'},weekly:{type:'boolean'}}});
const years=Number(values.years);
const db=new DatabaseSync(join(root,'runtime','marketdata','daily.sqlite'),{readOnly:true});
const calendar=db.prepare('select date from calendar order by date').all().map(r=>r.date);
db.close();
const dir=minuteRoot(root);
const now=new Date(Date.now()+8*3600000);
const today=now.toISOString().slice(0,10);
const last=calendar.findLast(d=>d<today||d===today&&now.getUTCHours()>=15);
if(!last||values.through&&values.through>last)throw Error('所选日期尚未收盘');
const output=resolve(values.output??join(root,'runtime','minute-studies'));
const example=(label,patch={})=>({label,rule:{...overnightExample,...patch},execution:sampleAllocation});
const plans=values.plans?JSON.parse(readFileSync(values.plans,'utf8')):[example('基础口径'),
  ...(values.compare?[example('缩量或一字涨停续持',{holdLimit:true}),example('最低价不破均价',{support:'low'}),
    example('盘中触板口径',{limitStyle:'hit'})]:[])];
if(!Array.isArray(plans)||!plans.length||plans.length>24)throw Error('每批需提供 1 至 24 个方案');
for(const plan of plans){
  plan.rule=intradayRule.parse(plan.rule);plan.execution=minuteExecution(plan.execution,plan.rule);
  if(typeof plan.label!=='string'||!plan.label||plan.label.length>80)throw Error('请提供方案名称');
}
if(values.weekly&&(!values.plans||years!==3||plans.length!==2||
   JSON.stringify(plans[0].execution)!==JSON.stringify(plans[1].execution)))throw Error('复盘需同仓位和三年窗口，依次指定原规则和候选');
const coverage=minuteCoverage(dir,calendar,values.through??last,years,values['allow-estimates'],
  plans.some(p=>p.rule.benchmark==='csi300')?'csi300':'main-equal');
console.log(JSON.stringify(coverage));
if(values.check)process.exit(0);
if(!coverage.ready||values.through&&coverage.through!==values.through)throw Error('所选区间存在缺口，未启动回放');
const dates=calendar.filter(d=>d>=coverage.from&&d<=coverage.through);
const binding=values.weekly?'weekly-research':sha(JSON.stringify(plans));
const controller=new AbortController();
process.once('SIGINT',()=>controller.abort());
mkdirSync(output,{recursive:true,mode:0o700});
const weekly=values.weekly?await minuteReview(dir,dates,plans[0].rule,plans[1].rule,plans[0].execution,controller.signal,output):undefined;
if(weekly)console.log(JSON.stringify({improved:weekly.improved,automatic:weekly.automatic,reason:weekly.reason}));
const results=weekly?.trials??await runMinuteStudy({dir,dates,years,plans,binding,signal:controller.signal,output,
  paths:Number(values.paths),seed:values.seed,books:values.books,requireBooks:values['require-books'],
  progress:(n,total)=>{if(n%50===0||n===total)console.error(n+'/'+total);}});
const comparisons=results.map(t=>({label:t.minute.label,...metrics(t),trades:t.trades,digest:t.minute.digest}));
for(const t of results){
  t.minute.alternatives=comparisons;
  const {rule,execution,label}=t.minute;
  const brief=Object.values(rulesText(rule,execution)).join('\n\n');
  const path=join(output,t.id,'report.html');
  const info={id:t.id,origin:'本机分钟研究',title:label,through:t.through,created:Date.now(),...metrics(t)};
  const html=board(info,{brief,draft:{ready:{package:{guide:JSON.stringify(rule,null,2),strategy:{execution}}}}},t);
  writeFileSync(path,html,{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({...info,path,signals:t.minute.signals,trades:t.trades,prefixes:t.minute.prefixes,proxies:t.minute.proxies,digest:t.minute.digest,binding}));
}
