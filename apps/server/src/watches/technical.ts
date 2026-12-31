import { recordRun } from '../settings/task-logs.js';
import { randomUUID } from 'node:crypto';
import { AppError } from '../errors.js';
import type { Store } from '../store/index.js';
import { transaction } from '../store/db.js';
import { normalizeSymbolCode } from '../symbols.js';
import { marketSession } from '../dashboard/market.js';
import type {Bar,Crossing,MarketTick} from './indicators.js';
import { toMessageDto,toTaskDto } from '../api/dto.js';
import type { EventBus } from '../events/index.js';
import type { SignalHub } from '../events/signals.js';
import type { NotificationService } from '../notifications/service.js';

export const pendingTape='分时 DDX、分时博弈、内外盘差待接入有定义的盘口数据。';
export const technicalPeriod='已完成的5分钟K线 · 不复权';
type Monitor={code:string;title:string;held:number;followed:number;manual:number;enabled:number;removed:number;created_at:string;
  checked_at:string|null;state:string;bar_time:string|null};
export interface TechnicalOptions{
  store:Store;bus:EventBus;notifications:NotificationService;now:()=>Date;
  signals?:SignalHub;
  hired:()=>boolean;canReadHoldings:()=>boolean;active:()=>boolean;tradingDay:(date:Date)=>boolean;
  followed?:()=>Set<string>;
  automaticFollowed?:()=>{code:string;name?:string}[];
  majorOnly?:boolean;
  names:Record<string,string>;holdings:()=>Promise<{code:string;name?:string}[]>;
  calculate:(bars:Bar[])=>Promise<Crossing[]>;
  quote?:(code:string)=>Promise<MarketTick|undefined>;
  analyze?:(taskId:string,title:string,summary:string)=>Promise<void>;
  bars:(code:string)=>Promise<{bars:Bar[];stale:boolean;timeBasis?:'start'|'end'|undefined}>;
}
const checkFailure = {
  fetch: '行情源暂不可用',
  validate: 'K线数据待核',
  calculate: '技术指标计算失败',
  persist: '盯盘结果保存失败',
} as const;
const recoverableStates=new Set<string>([...Object.values(checkFailure),'持仓数据待恢复','行情延迟或停牌','等待连续有效成交']);
const shanghaiClock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const signalNumber = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
const signalNames: Record<string,[string,string]> = {
  '价格与5周期均线':['股价','5周期均线'],
  'MACD DIF/DEA':['MACD 的快线','慢线'],
  'KD/KDJ K线与D线':['KDJ 的 K 线','D 线'],
  'DMI +DI/−DI':['DMI 的上行指标（+DI）','下行指标（−DI）'],
  'DMA(10,50)/AMA10':['DMA 线','其10周期均线'],
  'TRIX12/TRMA9':['TRIX 线','其9周期均线'],
  '成交量与前5周期均量的2倍':['这根 K 线的成交量','前5根 K 线平均成交量的2倍'],
  '价格与当日VWAP':['股价','当日成交量加权均价（VWAP）'],
};
function describeCrossing(event:Crossing) {
  const {name,before,after,levelBefore,levelAfter,up}=event;
  const direction=up?'升破':'跌破';
  const value=(n:number)=>signalNumber.format(n);
  const subject=name.startsWith('PSY12')?'最近12根 K 线中上涨的比例':
    name.startsWith('RSI14')?'14周期相对强弱指标（RSI）':
    name==='KDJ J线与100'?'KDJ 的 J 线':name==='日涨跌幅（%）'?'当日涨跌幅':name;
  if(name.startsWith('PSY12') || name==='日涨跌幅（%）')
    return `${subject}从 ${value(before)}% 变为 ${value(after)}%，${direction} ${value(levelAfter)}%`;
  if(name==='量比')return `量比从 ${value(before)} 倍变为 ${value(after)} 倍，${up?'超过':'低于'} ${value(levelAfter)} 倍`;
  const comparison=signalNames[name];
  if(comparison){
    const [label,reference]=comparison;
    const unit=name.startsWith('成交量')?' 股':name.startsWith('价格')?' 元':'';
    const line=levelBefore===levelAfter?`参考值 ${value(levelAfter)}${unit}`:`参考值由 ${value(levelBefore)}${unit} 变为 ${value(levelAfter)}${unit}`;
    return `${label}从 ${value(before)}${unit} 变为 ${value(after)}${unit}，${direction}${reference}（${line}）`;
  }
  return `${subject}从 ${value(before)} 变为 ${value(after)}，${direction} ${value(levelAfter)} 的参考线`;
}

export class TechnicalWatches{
  private pending:Promise<void>|undefined;
  constructor(private o:TechnicalOptions){}
  private get db(){return this.o.store.db;}
  private row(code:string){return this.db.prepare('SELECT * FROM technical_watches WHERE code=?').get(code) as unknown as Monitor|undefined;}
  summary(){
    const row=this.db.prepare(`SELECT COUNT(*) AS total,MAX(checked_at) AS checked
      FROM technical_watches WHERE removed=0 AND enabled=1 AND (manual=1 OR (?=1 AND (held=1 OR followed=1)))`)
      .get(Number(this.o.canReadHoldings()));
    return {total:Number(row?.total??0),checked:row?.checked?String(row.checked):null};
  }
  list(){
    return (this.db.prepare('SELECT * FROM technical_watches WHERE (removed=0 AND manual=1) OR held=1 OR followed=1 ORDER BY code').all() as unknown as Monitor[])
      .filter(r=>!!r.manual||this.o.canReadHoldings()).map(r=>({id:r.code,code:r.code,botId:'advisor',kind:'technical' as const,title:r.title,
        enabled:!!r.enabled&&!r.removed,createdAt:r.created_at,conditionText:technicalPeriod,state:r.removed?'已暂停':r.state,checkedAt:r.checked_at,
        sources:[...(r.held&&this.o.canReadHoldings()?['持仓']:[]),...(r.followed&&this.o.canReadHoldings()?['自选股']:[]),...(r.manual?['客户点名']:[])],pending:pendingTape}));
  }
  edit(raw:unknown,action:string,title?:unknown){
    const code=normalizeSymbolCode(String(raw??''));
    if(!/^[0-9]{6}\.(SH|SZ|BJ)$/.test(code))throw new AppError(400,'stock','请输入沪深北股票代码。');
    const row=this.row(code);
    if(action==='start'){
      if(!this.o.hired()||!Object.hasOwn(this.o.names,code))throw new AppError(400,'stock','请核对总顾问状态及证券名录。');
      this.upsert(code,this.o.names[code]!,'manual');
    }else{
      if(!row)throw new AppError(404,'watch','找不到这只股票的技术监测。');
      if(action==='rename'){
        if(typeof title!=='string'||!title.trim()||Array.from(title.trim()).length>40)throw new AppError(400,'title','名称须为1至40字。');
        this.db.prepare('UPDATE technical_watches SET title=? WHERE code=?').run(title.trim(),code);
      }else if(action==='delete')this.db.prepare('UPDATE technical_watches SET removed=1,enabled=0,manual=0 WHERE code=?').run(code);
      else if(action==='pause')this.db.prepare('UPDATE technical_watches SET enabled=0 WHERE code=?').run(code);
      else if(action==='resume'&&this.o.hired())this.db.prepare('UPDATE technical_watches SET enabled=1,removed=0,manual=CASE WHEN held=0 AND followed=0 THEN 1 ELSE manual END,state=?,bar_time=NULL WHERE code=?').run('待首份行情',code);
      else throw new AppError(400,'action','请核对操作及在岗状态。');
    }
    if(action==='pause'||action==='resume'||action==='delete'){
      this.db.prepare('DELETE FROM technical_ticks WHERE code=?').run(code);
      this.db.prepare('UPDATE technical_events SET delivered=1 WHERE code=? AND delivered=0').run(code);
    }
    const saved=this.row(code)!;
    return {code,enabled:!!saved.enabled&&!saved.removed,removed:!!saved.removed,state:saved.removed?'已删除':saved.enabled?saved.state:'已暂停',
      period:technicalPeriod,pending:pendingTape,href:'#/settings?tab=tasks&kind=technical&task='+code};
  }
  private upsert(code:string,name:string,source:'held'|'followed'|'manual'){
    this.db.prepare(`INSERT INTO technical_watches(code,title,${source},created_at) VALUES(?,?,1,?)
      ON CONFLICT(code) DO UPDATE SET ${source}=1`).run(code,(name||code)+'技术盯盘',this.o.now().toISOString());
  }
  sync(positions:{code:string;name?:string}[],source:'held'|'followed'='held'){
    const codes=new Set(positions.map(p=>normalizeSymbolCode(p.code)));
    transaction(this.db,()=>{
      for(const p of positions){const code=normalizeSymbolCode(p.code);this.upsert(code,p.name||this.o.names[code]||code,source);}
      for(const row of this.db.prepare(`SELECT code FROM technical_watches WHERE ${source}=1`).all()){
        if(!codes.has(String(row.code)))this.db.prepare(`UPDATE technical_watches SET ${source}=0 WHERE code=?`).run(row.code!);
      }
    });
  }
  tick(){return this.pending??=(this.run().finally(()=>{this.pending=undefined;}));}
  async idle(){await this.pending;}
  private async run(){
    if(!this.o.hired())return;
    let ledgerReady=false;
    if(this.o.automaticFollowed && this.o.canReadHoldings()) this.sync(this.o.automaticFollowed(),'followed');
    if(this.o.canReadHoldings()){
      try{const rows=await this.o.holdings();if(!this.o.hired())return;if(this.o.canReadHoldings()){this.sync(rows);ledgerReady=true;}}
      catch{this.db.prepare("UPDATE technical_watches SET state='持仓数据待恢复' WHERE held=1 AND manual=0").run();}
    }
    const at=this.o.now(), local=new Date(at.getTime()+8*3600_000).toISOString(), minute=local.slice(11,16);
    const closingWindow=(minute>='11:30'&&minute<='11:34')||(minute>='15:00'&&minute<='15:04');
    if(!this.o.active()||!this.o.tradingDay(at))return;
    const live=marketSession(at)==='trading'||closingWindow;
    const close=minute>='15:00'?'15:00':minute>='11:30'&&minute<'13:00'?'11:30':null;
    if(!live&&!close)return;
    const recoveryClose=live?undefined:Date.parse(local.slice(0,10)+'T'+close+':00+08:00');
    const followed=this.o.followed?.();
    const rows=this.list().filter(r=>r.enabled &&
      (r.sources.includes('自选股') || ledgerReady&&r.sources.includes('持仓') ||
        r.sources.includes('客户点名')&&(!followed||followed.has(r.code))) &&
      (live||recoverableStates.has(r.state)));
    for(let i=0;i<rows.length;i+=4)await Promise.all(rows.slice(i,i+4).map(async r=>{
      await Promise.all([this.evaluate(r.code,at,recoveryClose),live&&this.evaluateQuote(r.code,at)]);
    }));
    if(live)await this.deliver(at);
  }
  private async evaluate(code:string,at:Date,recoveryClose?:number){
    if(!Object.hasOwn(this.o.names,code)){this.db.prepare('UPDATE technical_watches SET state=? WHERE code=?').run('待接证券行情',code);return;}
    const prior=this.row(code)!;
    if(prior.checked_at&&at.getTime()-Date.parse(prior.checked_at)<(recoveryClose===undefined?50_000:5*60_000))return;
    let stage:keyof typeof checkFailure='fetch';
    const log=(state:string,bar:string|null)=>{
      if(state!==prior.state||bar!==prior.bar_time)recordRun(this.o.store,'technical',code,
        {at:at.toISOString(),title:'行情检查 · '+state,detail:code+(bar?' · 最近 K 线 '+bar:' · 尚无有效 K 线')});
    };
    const status=(value:string)=>{
      stage='persist';
      this.db.prepare('UPDATE technical_watches SET checked_at=?,state=? WHERE code=?').run(at.toISOString(),value,code);
      log(value,prior.bar_time);
    };
    try{
      const source=await this.o.bars(code);
      if(!this.o.active()||!this.o.hired())return;
      const current=this.row(code);
      if(!current?.enabled||current.removed||!current.manual&&(!(current.held||current.followed)||!this.o.canReadHoldings()))return;
      stage='validate';
      const stamp=(b:Bar)=>Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(b.time)?b.time:b.time+'+08:00');
      // Providers timestamp bars at different ends. Older gateways need a newer bar to confirm closure.
      const series=source.bars.filter(b=>Number.isFinite(stamp(b))&&stamp(b)<=(recoveryClose??at.getTime())).sort((a,b)=>stamp(a)-stamp(b));
      const newest=series.at(-1);
      if(source.stale||!newest||(recoveryClose??at.getTime())-stamp(newest)>6*60_000){status('行情延迟或停牌');return;}
      const bars=source.timeBasis==='end'?series:source.timeBasis==='start'
        ?series.filter(b=>stamp(b)+5*60_000<=(recoveryClose??at.getTime())):series.slice(0,-1);
      if(bars.some((b,i)=>!([b.open,b.high,b.low,b.close].every(v=>Number.isFinite(v)&&v>0))||
        b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||i>0&&stamp(b)<=stamp(bars[i-1]!))){status('K线数据待核');return;}
      const last=bars.at(-1),before=bars.at(-2);
      if(!last||!before||stamp(newest)-stamp(last)>5*60_000||!(Number(last.volume_shares)>0)){status('等待连续有效成交');return;}
      const closeTime=stamp(last)+(source.timeBasis==='start'?300_000:0);
      if(recoveryClose!==undefined&&closeTime!==recoveryClose){status('行情延迟或停牌');return;}
      const recovering=recoverableStates.has(current.state);
      const ready=bars.length>=61?'监测中':'部分指标预热中';
      const sameBar=current.bar_time===last.time;
      if(sameBar&&!recovering){status(ready);return;}
      const continuous=recoveryClose===undefined && !!current.checked_at && at.getTime()-Date.parse(current.checked_at)<=6*60_000
        && (current.state==='监测中'||current.state==='部分指标预热中'||(recovering&&current.bar_time===before.time));
      const freshCrossing=continuous && !sameBar && stamp(last)-stamp(before)===5*60_000 && !!current.bar_time;
      stage='calculate';
      const events=freshCrossing||recovering?await this.o.calculate(bars):[];
      stage='persist';
      if(!this.authorized(code) || this.row(code)?.bar_time!==current.bar_time)return;
      transaction(this.db,()=>{
        this.db.prepare('UPDATE technical_watches SET bar_time=?,checked_at=?,state=? WHERE code=?')
          .run(last.time,at.toISOString(),ready,code);
        log(ready,last.time);
        // A new subscription starts at the current market state; never replay a past crossover.
        if(!freshCrossing || stamp(last)<Date.parse(current.created_at))return;
        this.record(code,last.time,last.close,'5分钟已收线',events,at,stamp(last)+(source.timeBasis==='start'?300_000:0),
          (last.close/before.close-1)*100);
      });
    }catch(error){
      const failedStage=stage;
      const reason=error instanceof Error?error.message.replace(/[\r\n]/g,' ').slice(0,140):'未知异常';
      console.warn('[technical-watch]',at.toISOString(),code,failedStage,reason);
      if(this.authorized(code)){
        this.o.store.settings.set('technical.lastFailure.'+code,{at:at.toISOString(),stage:failedStage,reason});
        status(checkFailure[failedStage]);
      }
    }
  }
  private authorized(code:string){
    const r=this.row(code);
    return this.o.hired() && this.o.active() && !!r?.enabled && !r.removed &&
      (!!r.manual || (!!(r.held||r.followed) && this.o.canReadHoldings()));
  }
  private async evaluateQuote(code:string,at:Date){
    if(!this.o.quote||!Object.hasOwn(this.o.names,code))return;
    const tick=await this.o.quote(code).catch(()=>undefined);
    if(!tick||!this.authorized(code)||!Number.isFinite(tick.price)||tick.price<=0)return;
    const time=Date.parse(tick.quote_time),old=this.db.prepare('SELECT * FROM technical_ticks WHERE code=?').get(code);
    const age=at.getTime()-time;
    if(!Number.isFinite(age)||age<0||age>180_000||old&&Date.parse(String(old.stamp))>=time)return;
    transaction(this.db,()=>{
      this.db.prepare('INSERT OR REPLACE INTO technical_ticks VALUES(?,?,?,?)').run(code,tick.quote_time,tick.volume_ratio??null,tick.change_pct??null);
      if(!old||time-Date.parse(String(old.stamp))>5*60_000)return;
      const events:Crossing[]=[];
      for(const [name,before,after,level] of [
        ['量比',old.ratio,tick.volume_ratio,2],['日涨跌幅（%）',old.change_pct,tick.change_pct,3],
        ['日涨跌幅（%）',old.change_pct,tick.change_pct,-3]] as const){
        if(typeof before!=='number'||typeof after!=='number')continue;
        if(before<=level&&after>level||before>=level&&after<level)
          events.push({name,before,after,levelBefore:level,levelAfter:level,up:after>level});
      }
      this.record(code,tick.quote_time,tick.price,'盘中报价',events,at);
    });
  }
  private record(code:string,stamp:string,price:number,period:string,events:Crossing[],at:Date,displayTime=Date.parse(stamp),movePct=0){
    for(const up of [true,false]){
      const hits=events.filter(h=>h.up===up);
      if(!hits.length)continue;
      if(this.o.majorOnly){
        const categories=new Set(hits.map(hit=>hit.name.split(' ')[0]));
        const quoteThreshold=hits.some(hit=>hit.name==='日涨跌幅（%）');
        const priceCross=hits.some(hit=>hit.name.startsWith('价格'));
        const volumeSurge=events.some(hit=>hit.up&&hit.name.startsWith('成交量'));
        const sustainedDirection=(up?movePct:-movePct)>=0.8;
        if(!quoteThreshold && !(priceCross&&volumeSurge) && !(categories.size>=3&&sustainedDirection))continue;
        const recent=this.db.prepare('SELECT 1 FROM technical_events WHERE code=? AND direction LIKE ? AND created_at>=? LIMIT 1')
          .get(code,up?'%up':'%down',new Date(+at-30*60_000).toISOString());
        if(recent)continue;
      }
      const title=(this.o.names[code]||code)+' · '+period+'信号';
      const instrument=this.o.names[code] ? this.o.names[code]+'（'+code+'）' : code;
      const clock=Number.isFinite(displayTime)?shanghaiClock.format(displayTime):stamp;
      const quote=period==='盘中报价'?'盘中报':'这根5分钟 K 线收于';
      const values=hits.map(describeCrossing).join('；');
      const summary=`${instrument}${clock}，${quote} ${price.toFixed(2)} 元。${values}。`;
      const direction=period+(up?'up':'down');
      const taskId=randomUUID();
      const inserted=this.db.prepare('INSERT OR IGNORE INTO technical_events(code,bar_time,direction,task_id,title,summary,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(code,stamp,direction,taskId,title,summary,at.toISOString());
      if(inserted.changes&&this.o.signals){
        const happened=Number.isFinite(displayTime)?Math.min(displayTime,+at):+at;
        this.o.signals.publishMany([{kind:'security.technical',subject:code,source:'technical-watch',
          key:stamp+'/'+direction,occurredAt:new Date(happened).toISOString(),
          expiresAt:new Date(happened+5*60_000).toISOString(),payload:{price,period,direction,hits,taskId}}]);
      }
    }
  }
  private async deliver(at:Date){
    const rows=this.db.prepare('SELECT * FROM technical_events WHERE delivered=0 ORDER BY created_at').all();
    for(const r of rows){
      const id=String(r.task_id), title=String(r.title), text=String(r.summary), code=String(r.code);
      if(this.authorized(code)&&at.getTime()-Date.parse(String(r.created_at))<=5*60_000){
        if(!this.o.store.tasks.get(id)){
          try{
            if(!this.o.analyze || this.o.store.tasks.findRunning('advisor'))throw new Error('busy');
            await this.o.analyze(id,title,text);
          }catch{
            if(!this.authorized(code))continue;
            if(!this.o.store.tasks.get(id)){
              const t=this.o.store.tasks.create({id,botId:'advisor',title,startedAt:at.toISOString(),origin:'technical'});
              const message=this.o.store.messages.append({id:randomUUID(),botId:'advisor',taskId:t.id,role:'bot',kind:'text',
                content:text+(String(r.direction).startsWith('盘中')?'留意后续报价能否维持在参考线这一侧。':'留意下一根5分钟 K 线收盘时，信号是否仍然成立。'),meta:{code},createdAt:at.toISOString()});
              const done=this.o.store.tasks.finish(t.id,'done',at.toISOString());
              this.db.prepare('UPDATE tasks SET closed_at=? WHERE id=?').run(at.toISOString(),id);
              this.o.bus.publish({type:'message.created',botId:'advisor',taskId:id,message:toMessageDto(message)});
              this.o.bus.publish({type:'task.updated',botId:'advisor',taskId:id,task:toTaskDto(done)});
            }
          }
        }
        if(this.authorized(code)&&!this.o.store.notifications.countForTask(id))
          this.o.notifications.notify({botId:'advisor',taskId:id,title,body:Array.from(text).slice(0,300).join(''),level:this.o.majorOnly?'important':'info',localOnly:!this.o.majorOnly});
      }
      this.db.prepare('UPDATE technical_events SET delivered=1 WHERE task_id=?').run(id);
    }
  }
}
