// Inspect the complete set of attributed conditions, even when the user selects
// only one quote. Never silently substitute daily observations for intraday ones.
export function coverage(draft:{claims:{role:string;kind:string;quote:string;withdrawn?:boolean}[]}) {
  const rules=draft.claims.filter(c=>c.role==='作者'&&!c.withdrawn&&['交易','选股','风控'].includes(c.kind));
  const text=rules.map(c=>c.quote).join('\n').normalize('NFKC');
  const missing:string[]=[];
  if(/尾盘|午后|盘中|14:\d\d|收盘前/.test(text))missing.push('盘中下单需要当时的报价和委托时钟');
  if(/分时|黄线|日内新高|当日新高/.test(text))missing.push('分时回踩需要连续的分钟价量和成交额');
  if(/换手率|总市值|流通市值/.test(text))missing.push('换手和市值需要历史时点股本');
  if(/强于大盘|跑赢大盘/.test(text))missing.push('相对强弱需要同一时刻的指数');
  if(/涨停|跌停/.test(text))missing.push('涨跌停及例外需要历史涨跌停状态');
  if(/隔夜|次[日天]早盘|第二天早盘/.test(text))missing.push('隔夜退出需要次日早盘的卖出条件和成交证据');
  if(/财报|季报|年报|业绩预告|净利润|营收|现金流|市盈率|市净率|净资产收益率|\bROE\b/i.test(text))
    missing.push('财务条件需要信号当时已披露的版本，不能用后续修订值回填');
  if(/行业|板块排名|成分股|同行前|指数调入/.test(text))
    missing.push('行业比较和成分筛选需要当日归属，不能套用当前名单');
  if(/排除退市|剔除退市|排除.*ST股|风险警示|退市整理/i.test(text))
    missing.push('风险筛选需要当时可知的上市状态，不能提前剔除后来退市的股票');
  return missing;
}

type Observation={date:string;code:string;selected:boolean|null;change:number|null;status?:string};
type Daily={code:string;reason:string;close:number|null;archived?:boolean;suspended?:boolean};

function distribution(events:Observation[]){
  const values:number[]=[];
  const daily=new Map<string,{sum:number;n:number}>();
  for(const e of events){
    if(e.change===null||!Number.isFinite(e.change))continue;
    values.push(e.change);
    const row=daily.get(e.date)??{sum:0,n:0};
    row.sum+=e.change;
    row.n++;
    daily.set(e.date,row);
  }
  values.sort((a,b)=>a-b);
  const quantile=(q:number)=>{
    if(!values.length)return null;
    const pos=(values.length-1)*q,lo=Math.floor(pos);
    return values[lo]!+(values[Math.ceil(pos)]!-values[lo]!)*(pos-lo);
  };
  return {lower:quantile(.25),upper:quantile(.75),worst:values[0]??null,days:daily.size,
    equalDay:daily.size?[...daily.values()].reduce((s,row)=>s+row.sum/row.n,0)/daily.size:null};
}

export function sampleAudit(rows:Daily[],events:Observation[]){
  const quoted=new Set<string>(),all=new Set<string>(),recovered=new Set<string>();
  let gaps=0,unknown=0,repeats=0,archived=0;
  for(const row of rows){
    all.add(row.code);
    if(row.close==null)gaps++;
    else quoted.add(row.code);
    if(row.archived){archived++;recovered.add(row.code);}
    if(row.reason==='缺少历史数据'||row.reason==='前日状态未知')unknown++;
    if(row.reason==='连续信号'||row.reason==='同股窗口内重复')repeats++;
  }
  return {suspended:rows.filter(r=>r.suspended).length,symbols:all.size,unquoted:[...all].filter(code=>!quoted.has(code)),archived,recovered:[...recovered],
    gaps,unknown,repeats,immature:events.filter(e=>e.status==='未到期').length,
    missingWindow:events.filter(e=>e.status==='缺少窗口报价').length,
    groups:{all:distribution(events),included:distribution(events.filter(e=>e.selected===true)),
      excluded:distribution(events.filter(e=>e.selected===false)),unknown:distribution(events.filter(e=>e.selected===null))}};
}
