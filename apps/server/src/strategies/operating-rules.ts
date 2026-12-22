import type {CompositeStrategy} from './composite-strategy.js';
import type { WaveStock } from '../api/protocol.js';

export interface PositionEvidence {code:string; bought:string; cost:number; shares:number;
  entry?:WaveStock['evidence']; entryPrice?:number}

export function filingExit(stock:WaveStock|undefined,entry:WaveStock['evidence']){
  const period=entry?.reportPeriod;
  const correction=period?stock?.evidence?.earningsCorrections?.[period]:undefined;
  return !!(correction?.id&&correction.publishedAt&&correction.sue<0);
}

export function volumeDecayed(stock:WaveStock|undefined, position:PositionEvidence, age:number, archivedSignalVolume?:number) {
  const current=stock?.evidence, entry=position.entry;
  if(age<3||!current?.factor||current.factor!==entry?.factor)return false;
  const signalVolume=entry.signalVolume??archivedSignalVolume;
  if(current.recentVolumeMax3==null||current.recentHigh3==null||entry.signalHigh==null||!signalVolume)return false;
  return current.recentVolumeMax3<signalVolume/3&&current.recentHigh3<=entry.signalHigh;
}

export function reviewFscorePosition(day:string, stock:WaveStock|undefined, position:{bought:string; fscoreReviewedAt?:string}) {
  const anniversary=new Date((position.fscoreReviewedAt??position.bought)+'T00:00:00Z');
  anniversary.setUTCFullYear(anniversary.getUTCFullYear()+1);
  if(!(Date.parse(day+'T00:00:00Z')>=+anniversary))return;
  const evidence=stock?.evidence;
  if(evidence?.fscore==null||evidence.netAssets==null||evidence.pbSectorPct==null)return;
  return evidence.fscore>=8&&evidence.netAssets>0&&evidence.pbSectorPct<=.3?'保留':'退出';
}
export function exitReason(id:string, stock:WaveStock|undefined, position:PositionEvidence, age:number, maxHoldingSessions?:number) {
  const current=stock?.evidence;
  const entry=position.entry;
  const close=current?.adjusted;
  if (id==='earnings'&&filingExit(stock,entry)) return '入场财报已更正，盈利惊喜转负';
  if (id!=='earnings'&&stock?.events.includes('策略退出')) {
    const independent=current?.mechanicalMetrics?.composite_exit_without_filing;
    if(independent===undefined||independent===1)return '策略退出条件成立';
    if(entry?.mechanicalMetrics?.composite_filing_buy===1&&filingExit(stock,entry))
      return '复合退出条件成立，入场财报更正后盈利惊喜转负';
  }
  const deadlines:Record<string,number>={bollinger:10,spring:15,nr7:5,reversal:5,earnings:40};
  if (age>=(maxHoldingSessions??deadlines[id]??Infinity)) return '达到策略持仓期限';
  if (!current||close==null||!entry) return;
  const open=position.entryPrice!*(entry.factor??1);
  const comparableClose=(current.factor && entry.factor && current.factor!==entry.factor)?null:close;
  if (comparableClose===null) return;
  if (id==='turtle'&&entry.atr!=null&&close<open-2*entry.atr) return '跌破两倍入场ATR保护线';
  if (['pullback','bollinger','spring','nr7','reversal','volume'].includes(id)&&entry.anchor!=null&&close<entry.anchor)
    return '跌破该笔交易的信号支撑';
  if (id==='spring'&&entry.target!=null&&close>=entry.target) return '抵达信号日上方通道目标';
  if (id==='nr7'&&entry.anchor!=null&&open>entry.anchor&&close>=open+3*(open-entry.anchor)) return '达到三倍风险距离';
  if (id==='squeeze'&&age<=3&&entry.anchor!=null&&close<entry.anchor) return '突破后前三日回落至原上轨下方';
  if (id==='gap'&&entry.anchor!=null&&close<=entry.anchor) return '收盘补完信号缺口';
  if (id==='gap'&&age===5&&entry.signalHigh!=null&&current.recentHigh5!=null&&current.recentHigh5<=entry.signalHigh)
    return '持仓五日未超越信号高点';
}

// The scanner knows market-wide exits. Stops anchored to the actual fill and
// deadlines need a position. Combine the two votes once per component.
export function holdingVote(rule:CompositeStrategy|undefined,stock:WaveStock|undefined,
  position:PositionEvidence & {fscoreReviewedAt?:string},age:number,date:string){
  if(!rule)return;
  const current=stock?.evidence?.mechanicalMetrics,entry=position.entry?.mechanicalMetrics;
  const reasons=new Map<string,string>();
  for(const [index,part] of rule.components.entries()){
    const marketExit=current?.['__exit_'+index]===1;
    let reason=marketExit?'市场信号':undefined;
    if('rule' in part){
      if(part.rule.maxHoldingSessions&&age>=part.rule.maxHoldingSessions)reason='达到子策略期限';
    }else{
      const id=part.source.executor;
      const prefix=part.id+'_';
      if(id==='earnings'){
        reason=entry?.composite_filing_buy===1&&filingExit(stock,position.entry)?'入场财报更正':undefined;
      }
      // Do not use the aggregate "策略退出" as a separate component vote.
      const single=stock?{...stock,events:[]}:undefined;
      const holding={...position,entry:{...position.entry,anchor:entry?.[prefix+'anchor']??null,
        target:entry?.[prefix+'target']??null}};
      if(id!=='earnings'||entry?.composite_filing_buy===1)
        reason??=exitReason(id,single,holding,age);
      if(id==='fscore'&&stock&&current){
        const financial={...stock,evidence:{...stock.evidence,fscore:current[prefix+'fscore']??null,
          netAssets:current[prefix+'netAssets']??null,...(current[prefix+'pbSectorPct']!=null?
            {pbSectorPct:current[prefix+'pbSectorPct']!}:{})}};
        const review=reviewFscorePosition(date,financial,position);
        if(review){
          position.fscoreReviewedAt=date;
          if(review==='退出')reason='持仓一年复核未达入选条件';
        }
      }
    }
    if(reason)reasons.set(part.id,part.label+' · '+reason);
  }
  if(!reasons.size)return;
  const vote=rule.sell;
  const count=reasons.size;
  const score=rule.components.reduce((n,c)=>n+(reasons.has(c.id)?c.weight:0),0);
  const veto=rule.veto.some(id=>reasons.has(id));
  const passed=vote.mode==='any'||(vote.mode==='all'&&count===rule.components.length)||
    (vote.mode==='confirmation'&&reasons.has(vote.primary)&&count>=vote.matches)||
    (vote.mode==='weighted'&&score>=vote.points&&count>=vote.matches);
  if(veto||passed)return (veto?'复合否决':'复合退出')+' · '+[...reasons.values()].join('、');
}
