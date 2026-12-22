// Accept only the four public strategy inputs. Never take actions from the link.
export function trendDraft(hash:string){
  const m=/^#\/settings\?tab=strategies&create=fund&name=([^&]{1,120})&entry=([1-9]\d{0,2})&exit=([1-9]\d{0,2})&days=([1-9]\d{0,2})$/.exec(hash);
  if(!m)return;
  let name:string;
  try{name=decodeURIComponent(m[1]!);}catch{return;}
  if(!/^\p{Script=Han}{3,10}$/u.test(name)||m.slice(2).some(v=>+v<2||+v>120))return;
  return {name,entry:m[2]!,exit:m[3]!,days:m[4]!};
}

// Form values only build a declarative strategy. The same server-side validations
// and four rule simulations apply to forms, uploaded packages and clones.
export const trendPool='观察和买入要求至少 60 根有效日线，最近 20 根有效日线的成交额中位数不低于 5000 万元。排除简称无法核验、交易状态冲突、ST 和退市整理股票。';
export function trendPackage(name:string,lookback:number,exitDays:number,holding:number,requestId:string){
  if(!/^\p{Script=Han}{3,10}$/u.test(name))throw Error('请填写3～10 个汉字作为 Bot 名称。');
  for(const value of [lookback,exitDays,holding])
    if(!Number.isInteger(value)||value<2||value>120)throw Error('参数需填写 2 至 120 之间的整数。');
  const slug='user'+requestId.slice(0,8);
  const id=slug+'_fund';
  const title=lookback+' 日突破 · '+exitDays+' 日均线退出';
  const rules='收盘价高于此前 '+lookback+' 个交易日最高价时进入买入候选。收盘价跌破含当日的 '+exitDays+' 日均线时退出，最长持有 '+holding+' 个交易日。';
  const guide=[
    '## '+title,
    '使用本机数据站可取得的日线。按收盘时间对齐股票和交易日，最高价窗口仅取前期数据，均线使用当日及此前收盘价。缺失必要价格时跳过，等数据补齐后再评估。筛选只在模拟账户中执行。',
    '## 股票池与排序',
    trendPool+' 全市场数据覆盖率须达到 95%。覆盖统计包含上市不足 60 个交易日的新股。股价按复权因子调整，成交量比值为当日成交量除以前 '+lookback+' 根有效日线的平均成交量。',
    '## 观察和执行',
    '收盘价不低于均线时纳入观察。'+rules+' 同时出现多个候选时按成交量比值从高到低排序。候选名单交由本机 Agent 复核，是否成交还取决于模拟盘资金、交易时点与成交规则。信号本身不计为成交。',
    '## 校验和复盘',
    '用前期价格均为十元的合成序列检查规则。收盘十二元时触发突破，十元时保持观察，八元时触发退出，缺收盘价时不得产生买入信号。复盘时逐项核对当日价格、历史高点、均线与实际成交时间，单列停牌和缺数据。持续震荡时可能反复触发进出并积累交易成本。'
  ].join('\n\n');
  const base=[10,10,10,100];
  return {format:2,id,name,release:'1.0.0',portrait:'woman-20',
    introduction:'我关注近期价格突破阶段高点的股票，结合成交量判断候选顺序，尝试跟随一段持续的趋势。收盘价跌破保护均线或持仓时间达到上限时，我会按规则退出，再复盘突破是否有效，说明实际成交与原计划的差异。',
    persona:'研究日线趋势，列出突破失效的证据，缺少数据不补猜价格。',
    duties:'独立维护模拟盘、核对价格和成交约束。仅可使用本机获准的研究工具。',review:'对照触发条件、成交、遗漏和日终持仓。',guide,
    ruleCases:{format:1,scenarios:[['entry',[12,12,12,200]],['skip',base],['exit',[8,8,8,100]],['missing',null]].map(([kind,point])=>({kind,base,tail:[point],weekEnd:true,monthEnd:true}))},
    strategy:{id:slug,botId:id,name,title,summary:'按日线突破和成交量筛选候选',persona:'趋势研究',rules,
      history:'本地用户自定义，尚无经营业绩。',example:'前期最高价十元，收盘十二元可进入候选。',principle:'跟随价格突破，用均线和持有期约束退出。',
      sources:[{title:'用户配置的日线规则',url:'https://github.com/xionglaoshi/chives'}],cadence:'daily',
      reviewFocus:{title:'复核趋势和候选顺序',metrics:{close:'收盘价',prior:'前期最高价',line:'退出均线',activity:'成交量比值'}},
      mechanical:{version:'v1',metrics:{close:{kind:'close'},prior:{kind:'prior_high',sessions:lookback},line:{kind:'sma',sessions:exitDays},activity:{kind:'volume_ratio',sessions:lookback}},
        observe:[{left:'close',op:'gte',right:'line'}],buy:[{left:'close',op:'gt',right:'prior'}],sell:[{left:'close',op:'lt',right:'line'}],
        rank:{metric:'activity',order:'descending'},maxHoldingSessions:holding}}
  };
}
