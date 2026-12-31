import {transaction} from '../store/db.js';
import type {Store} from '../store/index.js';
import type {EventBus} from '../events/index.js';
import type {SignalHub} from '../events/signals.js';
import type {NotificationService} from '../notifications/service.js';
import {toMessageDto,toTaskDto} from '../api/dto.js';
import type {MarketDashboardDto} from '../api/protocol.js';
import {localTime,type FundDay,type WaveFund} from '../strategies/fund.js';
import {fields} from '../dashboard/desk-inputs.js';
import {recordRun} from '../settings/task-logs.js';

type Trade=FundDay['trades'][number];
type Plans={date?:string|undefined;counts:{plans:number;sell:number};complete:boolean};
type Fund={name:string;account:WaveFund;selection:()=>Plans};
type Options={
  store:Store;bus:EventBus;notifications:NotificationService;now:()=>Date;calendar:()=>string[];
  funds:()=>Map<string,Fund>;news:()=>Promise<unknown>;market:()=>Promise<MarketDashboardDto|undefined>;
};
const signed=(n:number)=> (n>0?'+':'')+n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const money=(n:number)=>n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})+' 元';
const filled=(t:Trade)=>t.price!=null&&t.price>0&&t.shares>0;

function fillLine(t:Trade){
  const gross=t.matching?.gross??t.price!*t.shares;
  const outcome=t.side==='卖出'?(t.realizedPnl==null?'已实现盈亏待核':'已实现盈亏 '+signed(t.realizedPnl)+' 元'):
    '成交价计本笔浮盈亏 '+signed(-t.cost)+' 元（含费用，尚未卖出）';
  return [localTime(new Date(t.at)).slice(11)+' '+t.side+' '+t.name+' '+t.code+' · '+t.status,
    t.shares+' 股 × '+Number(t.price!.toFixed(4))+' 元，成交额 '+money(gross)+'，费用 '+money(t.cost),
    outcome,t.remainder,t.reason].filter(Boolean).join('\n');
}

export function planLine(fund:Fund,prior:string|undefined){
  if(!fund.account.running)return fund.name+' · 未运行，暂无执行计划';
  const {date,counts,complete}=fund.selection();
  if(!date||date!==prior)return fund.name+' · 计划待核'+(date?'（信号截至 '+date+'）':'');
  const count=(n:number)=>n+' 只';
  return fund.name+' · 等待买入 '+count(counts.plans)+'，等待卖出 '+count(counts.sell)+(complete?'':'（仅计工作台已列信号，覆盖不全）');
}

export function closeLine(fund:Fund,day:string,calendar:string[]){
  const {account,name}=fund;
  const {days,live}=account.workbenchContext();
  const settled=days.at(-1)?.date===day;
  const row=settled?days.at(-1):live?.date===day?live:undefined;
  const view=account.workbenchOverview(false,calendar);
  const paused=view.status==='paused'?'（已暂停）':'';
  if(!row&&view.status==='paused')return {activity:name+paused+' · 无当日交易记录',result:name+' · 暂无当日结算，净值与盈亏待核',pending:false};
  if(!row||day<=(view.through??''))return {activity:name+paused+' · 当日经营记录待核',
    result:name+' · 今日净值和盈亏待核',pending:account.running};
  const trades=row.trades.filter(filled);
  const activity=name+paused+' · '+(trades.length?trades.map(t=>t.side+t.name+' '+t.shares+' 股').join('，'):
    settled?'今日没有交易':'截至最近记录暂无成交，待结算');
  const previous=days.at(settled?-2:-1);
  const base=previous?previous.equity:view.initial;
  const prior=calendar.findLast(d=>d<day);
  const pnl=settled&&view.daily!=null&&row.equity!=null&&base!=null&&(!previous||previous.date===prior)?row.equity-base:null;
  const nav=settled&&view.last?.date===day?view.fundNetAssetValue:null;
  return {activity,result:name+' · 净值 '+(nav==null?'待核':nav.toFixed(4))+'，今日盈亏 '+
    (pnl==null?'待核':signed(pnl)+' 元（'+signed(view.daily!*100)+'%）'),pending:!settled||nav==null};
}

// Only show dated public headlines. They never enter a prompt or a trading instruction.
export function headlines(raw:unknown,at:Date,prior:string|undefined){
  const day=localTime(at).slice(0,10);
  const selected=new Map<string,string>();
  const groups=Object.values(fields(raw)).map(fields);
  for(const group of groups){
    if(!Array.isArray(group.entries))continue;
    for(const item of group.entries){
      const r=fields(item),title=String(r.title??'').replace(/[\r\n[\]<>]/g,' ').trim();
      if(!title||!(r.day===day||prior&&r.day===prior)||r.publishedAt&&!(Date.parse(String(r.publishedAt))<=+at))continue;
      if(!/央行|利率|汇率|降准|财政|政策|证监会|国常会|国务院|A股|股指|美股|美联储|油价|关税|ETF|上证|沪深|两市|板块|人民币/.test(title))continue;
      const url=String(r.url??'');
      if(!/^https?:\/\/[^\s()<>]+$/.test(url))continue;
      selected.set(title.slice(0,18),String(r.day)+' · '+title.slice(0,90)+' ['+String(r.source||'来源').replace(/[[\]]/g,'')+']('+url+')');
    }
  }
  return [...selected.values()].sort((a,b)=>b.slice(0,10).localeCompare(a.slice(0,10))).slice(0,3);
}

function hasClosingIndexes(m:MarketDashboardDto|undefined,day:string,at:Date){
  if(!m||m.stale||!(Date.parse(m.asOf)<=+at))return false;
  const stamp=localTime(new Date(m.asOf));
  return stamp.slice(0,10)===day&&stamp.slice(11)>='15:00'&&m.indexes.some(i=>Number.isFinite(i.changePct));
}

export function marketLines(m:MarketDashboardDto|undefined,day:string,before:boolean,at:Date){
  if(!m||!Number.isFinite(Date.parse(m.asOf))||Date.parse(m.asOf)>+at)return ['大盘行情待核'];
  const stamp=localTime(new Date(m.asOf));
  if(!before&&!hasClosingIndexes(m,day,at))return ['当日收盘行情待核，最近快照 '+stamp.replace('T',' ')];
  const indexes=m.indexes.filter(i=>i.changePct!=null&&Number.isFinite(i.changePct));
  if(!indexes.length)return ['大盘指数涨跌待核'];
  const lines=[(before?'盘前参考，尚未开盘':'收盘行情')+' · '+stamp.replace('T',' ')+(m.stale?'（缓存）':''),
    indexes.map(i=>i.name+' '+signed(i.changePct!)+'%').join('，')];
  const {up,down}=m.breadth;
  const scope=[up!=null&&down!=null?'上涨 '+up+' 家，下跌 '+down+' 家':'',m.amountYuan!=null&&m.amountYuan>0?'成交 '+(m.amountYuan/1e8).toFixed(2)+' 亿元':''];
  if(scope.some(Boolean))lines.push(scope.filter(Boolean).join('，'));
  const sorted=[...indexes].sort((a,b)=>b.changePct!-a.changePct!);
  const hi=sorted[0]!,lo=sorted.at(-1)!;
  const spread=hi.changePct!-lo.changePct!;
  if(spread>=0.01)lines.push(hi.name+'领先'+lo.name+' '+spread.toFixed(2)+' 个百分点。'+
    (before?'开盘后关注强弱差是否延续，以及上涨家数能否跟上。':hi.changePct!>0&&lo.changePct!<0?'主要指数方向分化，单看涨跌幅最大的指数容易高估整体表现。':
      up!=null&&down!=null&&up<down&&hi.changePct!>0?'指数走强，但下跌家数更多，需留意上涨集中度。':'可对照持仓风格，区分指数变化与个股表现。'));
  return lines;
}

export class AdvisorReports{
  constructor(private o:Options){}
  private sent(key:string){return !!this.o.store.messages.get('advisor-report:'+key);}
  private deliver(key:string,title:string,body:string,at:Date){
    const {store,bus,notifications}=this.o,botId='advisor',messageId='advisor-report:'+key,createdAt=at.toISOString();
    const receipt=transaction(store.db,()=>{
      if(this.sent(key))return;
      const t=store.tasks.create({botId,startedAt:createdAt,origin:'inspiration',title});
      const message=store.messages.append({id:messageId,taskId:t.id,botId,role:'bot',kind:'text',content:body,
        meta:{source:'inspiration',adviceOrigin:'advisor-report'},createdAt});
      const task=store.tasks.finish(t.id,'done',createdAt);
      const record={id:messageId,origin:'advisor-report',bot:botId,title,body,at:createdAt,facts:[],subject:'模拟基金',angle:'经营汇报'};
      store.db.prepare('INSERT INTO inspiration_log(id,at,bot,task_id,record) VALUES(?,?,?,?,?)').run(messageId,createdAt,botId,t.id,JSON.stringify(record));
      const notice=store.notifications.add({id:'inspiration:'+messageId,taskId:t.id,messageId,botId,title,body,
        level:'important',inboxKind:'inspiration',createdAt});
      return {task,message,notice};
    });
    if(receipt)return ()=>{
      const {task,message,notice}=receipt;
      bus.publish({type:'task.updated',botId,taskId:task.id,task:toTaskDto(task)});
      bus.publish({type:'message.created',botId,taskId:task.id,message:toMessageDto(message)});
      notifications.publishCreated(notice);
    };
  }
  consume(hub:SignalHub){
    const at=this.o.now(),day=localTime(at).slice(0,10),publish:(()=>void)[]=[];
    const funds=this.o.funds();
    hub.consume('fund-notifications.v1',['trade.execution'],event=>{
      const fund=funds.get(event.subject);
      if(!fund||event.source!=='fund-ledger'||event.payload.date!==day||!Array.isArray(event.payload.trades))return;
      const accountId=fund.account.usageIdentity().id;
      if(!accountId||event.payload.accountId!==accountId)return;
      if((fund.account.workbenchSelection('summary').replayThrough??'')>=day)return;
      const ledger=fund.account.workbenchDay(day);
      if(!ledger)return;
      for(const [i,t] of ledger.trades.entries()){
        if(!filled(t)||!event.payload.trades.some(r=>r.code===t.code&&r.side===t.side&&r.at===t.at&&r.shares===t.shares&&r.price===t.price))continue;
        const notify=this.deliver('fill:'+accountId+':'+day+':'+i,fund.name+' · 模拟'+t.side+t.name,day+' · '+fillLine(t),at);
        if(notify)publish.push(notify);
      }
    });
    // The signal cursor, message and notification have all committed before any UI event.
    for(const send of publish)send();
  }
  async tick(){
    const {now,calendar,store}=this.o,at=now(),stamp=localTime(at),day=stamp.slice(0,10),time=stamp.slice(11);
    const before=time>='09:00'&&time<'09:30';
    if(!calendar().includes(day)||!before&&time<'15:10')return;
    const key=(before?'open:':'close:')+day,late='pending/'+key;
    const update=this.sent(key);
    if(update&&(before||!store.settings.get(late)||this.sent('update:'+key)))return;
    const prior=calendar().findLast(d=>d<day);
    const activity:string[]=[],results:string[]=[];
    let pending=false;
    for(const fund of this.o.funds().values()){
      try{
        if(before)activity.push(planLine(fund,prior));
        else{
          const row=closeLine(fund,day,calendar());
          activity.push(row.activity);results.push(row.result);pending||=row.pending;
        }
      }catch{
        activity.push(fund.name+' · '+(before?'买卖计划':'今日交易')+'待核');
        if(!before){results.push(fund.name+' · 今日净值和盈亏待核');pending=true;}
      }
    }
    if(pending&&(update||time<'15:30'))return;
    const [market,news]=await Promise.all([this.o.market().catch(()=>undefined),this.o.news().catch(()=>undefined)]);
    const end=now();
    if(localTime(end).slice(0,10)!==day||before&&localTime(end).slice(11)>='09:30')return;
    // Preserve the first summary even if index quotes arrive later than fund settlements.
    const marketPending=!before&&!hasClosingIndexes(market,day,end);
    if(update&&marketPending&&store.settings.get(late)==='market')return;
    const focus=headlines(news,at,before?prior:undefined);
    const lines=marketLines(market,day,before,end);
    if(before)lines.push('开盘先看中证全指与创业板指是否同向，再对照上涨和下跌家数，区分普涨与局部走强。');
    const body=[lines.join('\n'),focus.length?'值得关注\n'+focus.join('\n'):'暂无可核实的当期市场要闻',
      (before?'各基金交易计划（按工作台信号，含受限标的）':'各基金今日模拟交易')+'\n'+(activity.join('\n')||'暂无基金 Bot'),
      results.length?'今日净值与盈亏\n'+results.join('\n'):''].filter(Boolean).join('\n\n');
    const send=transaction(store.db,()=>{
      if(pending||marketPending)store.settings.set(late,pending?'settlement':'market');
      else store.settings.delete(late);
      return this.deliver((update?'update:':'')+key,day+(before?' 盘前分析':update?' 盘后补报':' 盘后分析'),body,end);
    });
    send?.();
  }
  failure(){
    recordRun(this.o.store,'advisor-service','suggestions',{at:this.o.now().toISOString(),title:'汇报未完成',detail:'请检查本机行情和模拟账本，后台将重试。'});
  }
}
