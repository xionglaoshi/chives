import {priority} from './priority.js';
import {auditOvernight} from './intraday.js';
import {coverage,sampleAudit} from './coverage.js';
import {periods} from './periods.js';
import {strictReplay,tradingRule} from './strict.js';
import {basket,estimate,assumptions,type Bar} from './estimate.js';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {z} from 'zod';
import {AppError} from '../errors.js';
import {fundStrategyPython} from '../strategies/fund-rule-cases.js';

const sessions=z.number().int().min(1).max(252);
const cmp=z.enum(['gt','gte','lt','lte','eq']);
export const hypothesis=z.strictObject({
  metric:z.enum(['prior_high','prior_low','sma']),period:sessions,compare:cmp,
  filter:z.enum(['volume_ratio','return']),length:sessions,op:cmp,threshold:z.number().min(-10000).max(10000)
});
const settings=z.strictObject({
  vote:z.enum(['all','any']).optional(),blind:z.boolean().optional(),rule:hypothesis,claim:z.number().int().min(0).max(11),
  start:z.iso.date(),end:z.iso.date(),window:z.union([z.literal(1),z.literal(5),z.literal(10),z.literal(20)]),
  codes:z.array(z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/)).min(1).max(500)
}).refine(s=>s.start<=s.end&&(Date.parse(s.end)-Date.parse(s.start)+86400000)*s.codes.length<=86400000*30000);
type Settings=z.infer<typeof settings>;
export function compileSignal(s:Settings){
  const r=s.rule;
  return {vote:s.vote,start:s.start,end:s.end,cutoff:s.end,window:s.window,codes:[...new Set(s.codes)].sort(),
    rule:{metrics:{price:{kind:'close'},line:{kind:r.metric,sessions:r.period},factor:{kind:r.filter,sessions:r.length}},
      base:[{left:'price',op:r.compare,right:'line'}],filter:[{left:'factor',op:r.op,right:r.threshold}]}};
}
export const sharedSetup=z.strictObject({rule:hypothesis,codes:z.array(z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/)).min(1).max(500),
 start:z.iso.date(),end:z.iso.date(),window:z.union([z.literal(1),z.literal(5),z.literal(10),z.literal(20)]),snapshot:z.string().regex(/^[a-f0-9]{64}$/)});
const fingerprint=(body:string)=>createHash('sha256').update('signals-v1')
  // Keep the public result fingerprint compatible with cards issued before inputDigest.
  .update(body.replace(/^\{"inputDigest":"[0-9a-f]{64}",/,'{')).digest('hex');
const id=z.uuid();
const action=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('trial'),id,revision:z.number().int().positive(),confirmed:z.literal(true),settings}),
  z.strictObject({action:z.literal('intradayAudit'),id,raw:z.string().min(1).max(700000).optional(),revision:z.number().int().positive(),code:z.string().regex(/^\d{6}\.(SH|SZ|BJ)$/),start:z.iso.date(),end:z.iso.date()}),
  z.strictObject({action:z.literal('experiments'),id}),
  z.strictObject({action:z.literal('stopTrial'),id}),
  z.strictObject({action:z.enum(['strict','estimate']),id,trial:id,params:assumptions}),
  z.strictObject({action:z.literal('book'),id,trial:id,digest:z.string().regex(/^[a-f0-9]{64}$/)}),
  z.strictObject({action:z.literal('reveal'),id,trial:id}),
  z.strictObject({action:z.literal('practice'),id,trial:id}),
  z.strictObject({action:z.literal('bookmark'),id,trial:id,code:z.string(),date:z.iso.date(),save:z.boolean()}),
  z.strictObject({action:z.literal('explain'),id,trial:id,code:z.string(),date:z.iso.date()})
]);
type Sample={code:string;date:string;selected:boolean|null;change:number|null};
type Result={inputDigest?:string;events:Sample[];audit:(Bar&{reason:string})[];summary:unknown;coverage:string;through:string};
export function calculate(root:string,daily:string,s:Settings,signal:AbortSignal){
  return priority.run(signal,()=>new Promise<Result>((resolve,reject)=>{
    const child=execFile(fundStrategyPython(root),['-B',join(root,'scripts','idea_signals.py'),daily],
      {maxBuffer:32*1024*1024,encoding:'utf8'},(err,stdout)=>{
        if(err)return reject(new AppError(422,'idea_run',signal.aborted?'试算已取消。':'未能完成试算，请检查本机日线覆盖与 Python 环境。'));
        try{resolve(JSON.parse(stdout));}catch{reject(new AppError(422,'idea_output','试算结果不完整。'));}
      });
    priority.supervise(child,signal,90000);
    child.stdin?.on('error',()=>{}).end(JSON.stringify(compileSignal(s)));
  }));
}

export class Trials {
  private running?:{owner:string;id:string;ctrl:AbortController}|undefined;
  constructor(private db:DatabaseSync,private root:string,private daily:string,private through:()=>string,private archive?:string){
    db.exec(`CREATE TABLE IF NOT EXISTS idea_trials(
      trial TEXT PRIMARY KEY, owner TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,
      created TEXT NOT NULL,revealed TEXT,settings TEXT NOT NULL,digest TEXT NOT NULL,result BLOB NOT NULL,
      FOREIGN KEY(owner,id,revision) REFERENCES idea_drafts(owner,id,revision) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS idea_trials_owner ON idea_trials(owner,id,created);
      CREATE TABLE IF NOT EXISTS idea_seen(
        owner TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,seen TEXT NOT NULL,PRIMARY KEY(owner,start,end));
      CREATE TABLE IF NOT EXISTS idea_marks(
        trial TEXT NOT NULL REFERENCES idea_trials(trial) ON DELETE CASCADE, code TEXT NOT NULL,day TEXT NOT NULL,
        PRIMARY KEY(trial,code,day));
      CREATE TABLE IF NOT EXISTS idea_books(
       trial TEXT NOT NULL REFERENCES idea_trials(trial) ON DELETE CASCADE,digest TEXT NOT NULL,
       mode TEXT NOT NULL,created TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(trial,digest))`);
    db.exec(`INSERT OR IGNORE INTO idea_seen
      SELECT owner,json_extract(settings,'$.start'),json_extract(settings,'$.end'),revealed
      FROM idea_trials WHERE revealed IS NOT NULL`);
  }
  card(owner:string,trial:string,digest:string){
    const row=this.db.prepare(`SELECT t.settings,t.result,b.mode FROM idea_trials t JOIN idea_books b USING(trial)
      WHERE t.owner=? AND t.trial=? AND b.digest=?`).get(owner,trial,digest);
    if(!row)throw new AppError(404,'idea_card','找不到研究版本。');
    const {start,end,window}=settings.parse(JSON.parse(String(row.settings)));
    const {summary}=JSON.parse(String(row.result));
    const group=(k:string)=>{
      const {count,valid,up,average}=summary[k];
      return {count,valid,up,average};
    };
    return {start,end,window,snapshot:fingerprint(String(row.result)),digest,mode:row.mode,all:group('all'),included:group('included'),excluded:group('excluded')};
  }
  seed(owner:string,trial:string,digest:string){
    const row=this.db.prepare(`SELECT t.settings,b.body,d.body AS draft FROM idea_trials t JOIN idea_books b ON b.trial=t.trial JOIN idea_drafts d ON d.owner=t.owner AND d.id=t.id AND d.revision=t.revision
      WHERE t.owner=? AND t.trial=? AND b.digest=? AND t.revealed IS NOT NULL`).get(owner,trial,digest);
    if(!row)throw new AppError(404,'idea_seed','没有找到已确认的回放版本。');
    const s=settings.parse(JSON.parse(String(row.settings)));
    const missing=coverage(JSON.parse(String(row.draft)));
    if(missing.length)throw new AppError(422,'idea_coverage','不能用日线替代原策略。'+missing.join('。'));
    const book=JSON.parse(String(row.body));
    if(!book.filtered.complete)throw new AppError(422,'idea_gap','该版本回放不完整。');
    const {slippage,exitDays,...policy}=assumptions.parse(book.params);
    const mechanical=tradingRule(s.rule,exitDays,true);
    const execution={...policy,allowCodes:[...new Set(s.codes)].sort()};
    const r=s.rule,op={gt:'高于',gte:'不低于',lt:'低于',lte:'不高于',eq:'等于'};
    const threshold=r.filter==='volume_ratio'?'量比':'涨跌幅';
    const signals='收盘价'+op[r.compare]+({sma:'均线',prior_high:'此前最高价',prior_low:'此前最低价'})[r.metric]+'（'+r.period+'日），'+r.length+'日'+threshold+op[r.op]+r.threshold+'，按'+threshold+'降序。';
    return {mechanical,execution,signals,exit:'收盘低于'+exitDays+'日均线，下次开盘尝试卖出。'};
  }
  private seen(owner:string,start:string,end:string){
    return this.db.prepare('SELECT 1 FROM idea_seen WHERE owner=? AND start<=? AND end>=?').get(owner,end,start);
  }
  stop(owner:string,id:string){
    if(this.running?.id===id&&this.running.owner===owner)this.running.ctrl.abort();
  }
  async handle(owner:string,raw:unknown){
    const parsed=action.safeParse(raw);
    if(!parsed.success)throw new AppError(400,'idea_settings','请核对条件、区间和代码。天数与标的数的乘积最多 30,000。');
    const p=parsed.data;
    const {id}=p;
    if(p.action==='intradayAudit'){
      if(!this.db.prepare('SELECT 1 FROM idea_drafts WHERE owner=? AND id=? AND revision=?').get(owner,id,p.revision))
        throw new AppError(404,'idea_missing','找不到对应的研究版本。');
      return auditOvernight(this.daily,this.archive,this.through(),p.code,p.start,p.end,p.raw);
    }
    if(p.action==='stopTrial'){this.stop(owner,id);return {stopped:true};}
    if(p.action==='experiments')return {items:this.db.prepare(
      'SELECT trial,revision,created,revealed FROM idea_trials WHERE owner=? AND id=? ORDER BY created DESC').all(owner,id)};
    let trial:string;
    if(p.action==='trial'){
      if(this.running)throw new AppError(409,'idea_busy','本机已有试算任务。');
      const row=this.db.prepare('SELECT revision,body FROM idea_drafts WHERE owner=? AND id=? ORDER BY revision DESC LIMIT 1').get(owner,id);
      if(!row||row.revision!==p.revision)throw new AppError(409,'idea_changed','请重新打开最新研究。');
      const draft=JSON.parse(String(row.body));
      const claim=draft.claims[p.settings.claim];
      if(draft.parents&&(p.settings.vote||!claim||JSON.stringify(p.settings.rule)!==JSON.stringify(claim.proposal)))
        throw new AppError(422,'idea_pinned','组合规则与保存时不同，请从原材料另建组合。');
      if(coverage(draft).length&&!claim?.proposal)throw new AppError(422,'idea_coverage','原文包含日线不能验证的条件，且所选原话没有对应公式。请单独保存可验证的选股条件。');
      if(!claim||claim.withdrawn||/撤回|作废|不再主张|取消此前|收回.*(?:说法|建议)/.test(claim.quote)||claim.role!=='作者'||!['选股','交易'].includes(claim.kind))
        throw new AppError(422,'idea_kind','仅支持已核对的作者选股或交易方法。');
      if(p.settings.end>this.through())throw new AppError(422,'idea_time','截止日不能晚于本机已收盘数据。');
      const ctrl=new AbortController();
      this.running={id,owner,ctrl};
      try{
        const result=await calculate(this.root,this.daily,p.settings,ctrl.signal);
        ctrl.signal.throwIfAborted();
        if(p.settings.blind&&this.seen(owner,p.settings.start,p.settings.end))
          throw new AppError(409,'idea_seen','此时段与已揭晓结果重叠，请换一段未看过的时间或改为普通研究。');
        const body=JSON.stringify(result), config=JSON.stringify(p.settings);
        const hash=createHash('sha256').update('signals-v1').update(config).update(body).digest('hex');
        trial=randomUUID();
        const created=this.db.prepare(`INSERT INTO idea_trials(trial,owner,id,revision,created,settings,digest,result)
          SELECT ?,?,?,?,?,?,?,? WHERE (SELECT MAX(revision) FROM idea_drafts WHERE owner=? AND id=?)=?`)
          .run(trial,owner,id,p.revision,new Date().toISOString(),config,hash,body,owner,id,p.revision);
        if(!created.changes)throw new AppError(409,'idea_changed','材料已更改，请重新试算。');
      }finally{this.running=undefined;}
    }else trial=p.trial;
    const row=this.db.prepare('SELECT * FROM idea_trials WHERE owner=? AND id=? AND trial=?').get(owner,id,trial);
    if(!row)throw new AppError(404,'idea_trial','没有此试算。');
    const result:Result=JSON.parse(String(row.result));
    const common={trial,settings:JSON.parse(String(row.settings)),revision:row.revision};
    if(p.action==='book'){
      const saved=this.db.prepare('SELECT body FROM idea_books WHERE trial=? AND digest=?').get(trial,p.digest);
      if(!saved)throw new AppError(404,'idea_book','回放不存在。');
      return {saved:JSON.parse(String(saved.body)),digest:p.digest};
    }
    if(p.action==='estimate'||p.action==='strict'){
      const sourceDraft=this.db.prepare('SELECT body FROM idea_drafts WHERE owner=? AND id=? AND revision=?').get(owner,id,row.revision!);
      if(!sourceDraft||coverage(JSON.parse(String(sourceDraft.body))).length)
        throw new AppError(422,'idea_coverage','当前只能观察日线信号，完整策略缺少必要的历史条件。');
      if(common.settings.vote)throw new AppError(422,'idea_vote','模板组合只验证入选票。请通过创建会议补齐交易和退出条件。');
      if(!row.revealed)throw new AppError(409,'idea_blind','先揭晓选股结果。');
      if(!result.audit.length||!result.audit[0]?.warm||!result.audit.some(b=>b.open))
        throw new AppError(422,'idea_data','此版本没有日线成交估算所需的数据，请重新试算。');
      const save=<T extends object>(books:T)=>{
        const entry={...books,mode:p.action,basket:basket(result.audit),signalDigest:row.digest};
        const body=JSON.stringify(entry);
        const digest=createHash('sha256').update('ledger-v1').update(body).digest('hex');
        this.db.prepare('INSERT OR IGNORE INTO idea_books VALUES(?,?,?,?,?)').run(trial,digest,p.action,new Date().toISOString(),body);
        return {...entry,digest};
      };
      if(p.action==='strict'){
        if(!this.archive||this.running)throw new AppError(409,'idea_busy','盘口档案未配置或已有试算。');
        const ctrl=new AbortController();
        this.running={owner,id,ctrl};
        try{
          const books=await priority.run(ctrl.signal,()=>strictReplay(this.archive!,result.audit,common.settings.rule,p.params,ctrl.signal));
          return save({trial,params:p.params,...books});
        }finally{this.running=undefined;}
      }
      return save({trial,params:p.params,filtered:estimate(result.audit,p.params,true),baseline:estimate(result.audit,p.params,false)});
    }
    if(p.action==='reveal'){
      const {start,end,blind}=common.settings;
      if(blind&&!row.revealed&&this.seen(owner,start,end))
        throw new AppError(409,'idea_seen','该时段已有其他试算揭晓，不能用作独立留出期。');
      this.db.prepare('INSERT OR IGNORE INTO idea_seen VALUES(?,?,?,?)').run(owner,start,end,new Date().toISOString());
      const draft=this.db.prepare('SELECT body,updated FROM idea_drafts WHERE owner=? AND id=? AND revision=?').get(owner,id,row.revision!);
      const source=JSON.parse(String(draft!.body)).source;
      const imported=this.db.prepare("SELECT min(updated) AS at FROM idea_drafts WHERE owner=? AND id=? AND json_extract(body,'$.digest')=?")
        .get(owner,id,JSON.parse(String(draft!.body)).digest);
      const timeline=periods(result.events,source.published,String(imported?.at),String(row.created));
      this.db.prepare('UPDATE idea_trials SET revealed=coalesce(revealed,?) WHERE trial=?').run(new Date().toISOString(),trial);
      const {audit,...data}=result;
      const books=this.db.prepare('SELECT digest,mode,created FROM idea_books WHERE trial=? ORDER BY created DESC').all(trial);
      const marks=this.db.prepare('SELECT code,day AS date FROM idea_marks WHERE trial=? ORDER BY day,code').all(trial);
      return {...common,...data,marks,digest:row.digest,snapshot:fingerprint(String(row.result)),checked:audit.length,quality:sampleAudit(audit,result.events),books,timeline,locked:row.created,imported:imported?.at,published:source.published};
    }
    if(p.action==='explain'||p.action==='bookmark'){
      if(!row.revealed)throw new AppError(409,'idea_blind','请先揭晓。');
      const audit=result.audit.find(r=>r.code===p.code&&r.date===p.date);
      if(!audit)throw new AppError(404,'idea_day','研究范围内无该交易日或标的。');
      if(p.action==='bookmark'){
        this.db.prepare(p.save?'INSERT OR IGNORE INTO idea_marks VALUES(?,?,?)':'DELETE FROM idea_marks WHERE trial=? AND code=? AND day=?').run(trial,p.code,p.date);
        return {saved:p.save};
      }
      return audit;
    }
    // Choose only by signal-time inputs. Do not return dates, symbols, classifications or outcomes.
    const byKey=new Map(result.audit.map((r,i)=>[r.code+'/'+r.date,i]));
    const samples=result.events.map((e,index)=>({index,key:createHash('sha256').update(e.code+'/'+e.date).digest('hex')}))
      .sort((a,b)=>a.key.localeCompare(b.key)).slice(0,3).map(({index})=>{
        const e=result.events[index]!;
        const a=result.audit[byKey.get(e.code+'/'+e.date)!]!;
        const inputs=({value,limit}:{value?:number|null;limit?:number|null})=>({value:value??null,limit:limit??null});
        return {index,base:a.base.map(inputs),filters:a.filters.map(inputs)};
      });
    return {...common,samples};
  }
}
