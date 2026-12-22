// Private, offline research. This process has no model, notification or order gateway.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync,existsSync,mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {WaveFund} from '../apps/server/dist/strategies/fund.js';
import {readStrategyEvidence} from '../apps/server/dist/strategies/strategy-evidence.js';
import {openingSnapshots,readOpeningEvidence} from '../apps/server/dist/strategies/opening-evidence.js';
import {originalOpeningSource} from '../apps/server/dist/strategies/fund-execution.js';
import {CompanyActionStore} from '../apps/server/dist/strategies/company-actions.js';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const [key,dir,data,daily,through,baseDay,comparisonFile,outputDirectory]=process.argv.slice(2);
if((!comparisonFile&&!['spring','ma'].includes(key))||!/^\d{4}-\d\d-\d\d$/.test(through))throw Error('试点范围无效');
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const catalog=read(join(root,'config/fund-strategies.json'));
const spec=catalog.find(item=>item.id===key);
const comparison=comparisonFile?read(resolve(comparisonFile)).funds.find(item=>item.strategy===key):null;
if(!spec||comparisonFile&&(!comparison||!outputDirectory||!baseDay))
  throw Error('缺少候选、独立输出目录或账本起始日');
const calendar=read(process.env.CHIVES_TRADING_CALENDAR||join(root,'config/trade_calendar.json'));
const {state,hash}=read(join(resolve(dir),'account.json'));
if(sha(state)!==hash||state.status!=='running'||state.version!==key+'-v1/model-v2'||state.scope?.kind==='season')
  throw Error('试点仅限原始策略及有效个人模拟账本');
if(comparison&&comparison.version!==state.version)throw Error('候选与账本规则版本不一致');
const store=comparison
  ?join(resolve(outputDirectory),key,sha([state.id,comparison.researchHash,baseDay]))
  :join(resolve(data),'fund-shadow',key,sha(state.id));
mkdirSync(store,{recursive:true,mode:0o700});
function save(path,obj){
  const tmp=path+'.'+randomUUID();
  writeFileSync(tmp,JSON.stringify(obj),{flag:'wx',mode:0o600});
  renameSync(tmp,path);
}
const seedPath=join(store,'seed.json');
if(!existsSync(seedPath)){
  const start=baseDay??through;
  const days=state.days.filter(d=>d.date<=start);
  if(!calendar.includes(start)||start>through||days.at(-1)?.date!==start||days.at(-1).equity==null||days.at(-1).gaps.length)
    throw Error('等待完整起始结算');
  const seed={...state,days};
  for(const k of ['opening','live','closeRetry','outbox'])delete seed[k];
  if(seed.valuations)seed.valuations=Object.fromEntries(Object.entries(seed.valuations).filter(([day])=>day<=start));
  save(seedPath,{state:seed,hash:sha(seed)});
}
const seed=read(seedPath);
if(seed.hash!==sha(seed.state)||seed.state.id!==state.id||seed.state.version!==state.version)throw Error('试点起点不符');
const start=seed.state.days.at(-1).date;
const sessions=calendar.filter(d=>d>start&&d<=through);
const actions=new CompanyActionStore(join(dirname(dirname(daily)),'corporate-actions'));
const work=mkdtempSync(join(tmpdir(),'chives-shadow-'));
const dbPath=join(work,'daily.sqlite');
const db=new DatabaseSync(dbPath);
try{
  db.exec('CREATE TABLE bars(code TEXT,date TEXT,close REAL,adj_factor REAL,volume REAL,PRIMARY KEY(code,date))');
  const insert=db.prepare('INSERT INTO bars VALUES(?,?,?,?,?)');
  const books=['control','replica','candidate'].map(label=>{
    const path=join(work,label);
    mkdirSync(path);
    save(join(path,'account.json'),seed);
    return new WaveFund('',work,spec.botId,key,false,undefined,state.id,path);
  });
  const audit=[];
  let issue='';
  for(const day of sessions){
    const evidence=readStrategyEvidence(join(data,'fund-strategy-evidence'),key,day,daily);
    if(!evidence){issue=day+' 缺策略档案';break;}
    const row=comparison?.sessions.find(item=>item.day===day);
    if(comparison&&(row?.close?.hash!==evidence.hash||typeof row.comparison!=='object')){
      issue=day+' 缺同源候选信号';break;
    }
    const kept=new Set(row?.comparison?.kept);
    const removed=new Set(row?.comparison?.removed);
    const frames=(readOpeningEvidence(join(data,'fund-opening-evidence'),day)??[]).filter(r=>r.source===originalOpeningSource);
    const snapshots=openingSnapshots(day,frames);
    db.exec('BEGIN');
    for(const r of evidence.valuation)insert.run(r.code,day,r.close,r.adj_factor,r.volume);
    db.exec('COMMIT');
    const summaries=[];
    for(const [index,book] of books.entries()){
      const planned=book.report().last.pending;
      const plan=async ({candidates,cash,reserved})=>{
        if(comparison&&candidates.some(r=>!kept.has(r.code)&&!removed.has(r.code)))
          issue=day+' 存在无法判断的候选信号';
        const selected=candidates.filter(r=>index!==2||(comparison?kept.has(r.code):
          key==='spring'?r.evidence?.score>0.005:r.volumeRatio>=1.8))
          .slice(0,Math.max(0,10-reserved.length));
        return candidates.map(r=>({code:r.code,budget:selected.includes(r)?Math.floor(cash/selected.length):0,reason:'影子等额研究'}));
      };
      const tick=(at,quotes,board)=>book.tick(()=>at,calendar,async d=>d===day?board:undefined,dbPath,
        async codes=>quotes.filter(q=>codes.includes(q.code)),plan,undefined,undefined,
        (d,t,codes)=>actions.assess(d,t,codes),undefined,undefined,undefined,undefined,'replay');
      for(const snap of snapshots)await tick(snap.at,snap.quotes);
      await tick(new Date(day+'T09:35:00+08:00'),[]);
      await tick(new Date(evidence.capturedAt),[],structuredClone(evidence.board));
      const report=book.report(),r=report.last;
      if(report.curve.at(-1)?.date!==day||r.equity===null||r.gaps.length||!r.closeReview?.checks.some(c=>c.label==='数据覆盖'&&c.state==='已核对')
        ||r.trades.some(t=>t.evidenceGap)||planned.some(o=>!r.trades.some(t=>t.code===o.code&&t.side===o.side))
        ||(report.lastDecision?.signalDate===day&&report.lastDecision.outcome!=='complete'))issue=day+' 成交或结算证据不足';
      summaries.push({cash:r.cash,equity:r.equity,positions:r.positions.map(p=>[p.code,p.shares,p.cost]),
        orders:r.pending.map(o=>[o.code,o.side,o.budget]),trades:r.trades.map(t=>[t.code,t.side,t.shares,t.price,t.cost,t.status])});
    }
    if(sha(summaries[0])!==sha(summaries[1]))throw Error('同规则复算不一致');
    if(issue)break;
    audit.push({day,board:evidence.hash,opening:sha(frames),control:summaries[0],candidate:summaries[2],
      different:sha(summaries[0].orders)!==sha(summaries[2].orders)});
  }
  const diff=audit.filter(r=>r.different).length;
  const startingEquity=seed.state.days.at(-1).equity;
  const metricsFor=label=>{
    let peak=startingEquity,maxDrawdown=0;
    for(const row of audit){
      const equity=row[label].equity;
      peak=Math.max(peak,equity);
      maxDrawdown=Math.max(maxDrawdown,1-equity/peak);
    }
    const endingEquity=audit.at(-1)?.[label].equity??startingEquity;
    return {startingEquity,endingEquity,gain:endingEquity/startingEquity-1,maxDrawdown};
  };
  const metrics=audit.length&&startingEquity>0
    ?{control:metricsFor('control'),candidate:metricsFor('candidate')}:null;
  const verifiedThrough=audit.at(-1)?.day??null;
  const result={key,start,through,verifiedThrough,metrics,seed:seed.hash,candidate:comparison?.candidate,researchHash:comparison?.researchHash,approval:false,audit,issue,
    message:'影子盘 · 等额研究 · '+start+' 起，已核 '+audit.length+' 日，委托差异 '+diff+' 日。'+(issue||'继续观察，未改正式策略')};
  save(join(store,through+'.json'),result);
  console.log(JSON.stringify({message:result.message,through,start,issue,days:audit.length,diff,verifiedThrough,metrics}));
}finally{db.close();rmSync(work,{recursive:true,force:true});}
