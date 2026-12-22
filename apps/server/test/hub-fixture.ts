import {fundPackageSchema} from '../src/bots/fund-package.js';
import type {FundRuleCases} from '../src/strategies/fund-rule-cases.js';
export function caseFixture(entryPrice=12):FundRuleCases {
  const base:FundRuleCases['scenarios'][number]['base']=[10,10,10,100];
  return {format:1,scenarios:[
    {kind:'entry',tail:[[entryPrice,entryPrice,entryPrice,200]]},
    {kind:'skip',tail:[base]},
    {kind:'exit',tail:[[8,8,8,100]]},
    {kind:'missing',tail:[null]},
  ].map(row=>({...row,base,weekEnd:true,monthEnd:true})) as FundRuleCases['scenarios']};
}
export function packageFixture(format:1|2=2) {
  return fundPackageSchema.parse({
    format,id:'breakout_fund',name:'寻势者',release:'1.0.0',portrait:'woman-20',
    introduction:'我观察成交活跃且价格稳步抬高的股票，尝试赚趋势持续带来的收益。我会等待收盘站上突破线并得到量能确认后才考虑买入。若价格跌回保护线以下，说明原有趋势失效，我按规则退出并复盘当时的证据。',
    persona:'以趋势为依据',duties:'独立经营模拟账户',review:'检查触发条件和实际成交',
    guide:format===1?'等待突破并核实信号':'等待突破并核实信号。'.repeat(390),
    ...(format===2?{ruleCases:caseFixture()}:{}),
    strategy:{id:'breakout_fixture',botId:'breakout_fund',name:'寻势者',title:'突破',summary:'规则选股',
      persona:'趋势研究',rules:'十元上方观察，十一元上方买入，九元下方退出',history:'隔离验证',example:'收盘十二元符合买入条件',
      principle:'价格越过阈值',sources:[{title:'规则',url:'https://example.com/rules'}],cadence:'daily',
      reviewFocus:{title:'复盘',metrics:{close:'收盘'}},
      mechanical:{version:'v1',metrics:{close:{kind:'close'}},
        observe:[{left:'close',op:'gt',right:10}],buy:[{left:'close',op:'gt',right:11}],
        sell:[{left:'close',op:'lt',right:9}],rank:{metric:'close',order:'descending'}}},
  });
}
