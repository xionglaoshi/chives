import type { StrategyDiagnosis, WaveDay, WaveStock } from '../api/protocol.js';
import type { FundStrategy } from './catalog.js';

type WaveConfiguration=Pick<FundStrategy,'id'|'nativeParameters'>;
export const waveEntrySignal=/^(启动|优先级[一二]确定)$/;
type EntryCheck=NonNullable<WaveStock['entryChecks']>[number];

export function waveEntryQualification(stock:WaveStock){
  return stock.events.some(event=>waveEntrySignal.test(event))&&stock.waveEntryAllowed!==false;
}

export function applyWaveParameters(board:WaveDay,config:WaveConfiguration):WaveDay{
  const parameters=config.nativeParameters;
  if(!parameters)return board;
  function test(label:string,actual:number|null,threshold:number):EntryCheck{
    return {stage:'买入',label,operator:'gte',actual,threshold,
      passed:threshold===0?true:actual===null?null:actual>=threshold};
  }
  return {...board,version:config.id+'-v1',stocks:board.stocks.map(stock=>{
    const entryChecks=[
      test('当日成交量相对前五日均量',stock.volumeRatio,parameters.minimumEntryVolumeRatio!),
      test('主升浪趋势评分',stock.main?.score??null,parameters.minimumTrendScore!),
    ];
    return {...stock,entryChecks,waveEntryAllowed:entryChecks.every(check=>check.passed===true)};
  })};
}

export function diagnoseWaveParameters(board:WaveDay,codes:readonly string[]):StrategyDiagnosis{
  const checks=board.stocks[0]?.entryChecks??[];
  return {date:board.date,version:board.version,coverage:board.coverage,
    criteria:[...checks.map(({stage,label,operator})=>({stage,label,...(operator?{operator}:{})})),
      {stage:'买入',label:'原策略触发启动或整理确认，且未触发退出'}],
    stocks:board.stocks.filter(stock=>codes.includes(stock.code)).map(stock=>({...stock,
      conditionValues:[...(stock.entryChecks??[]).map(({passed,actual,threshold}):[boolean|null,number|null,number|null]=>[passed,actual,threshold]),
        [stock.events.some(event=>waveEntrySignal.test(event))&&!stock.events.includes('主升浪移出'),null,null]]}))};
}
