import {normalizeSymbolCode} from './symbols.js';

// Choose data sources before reading any private record. This never grants permissions.
export function answerPlan(input:string) {
  const q=input.trim();
  const full=/(?:全面|完整|全部|全量).{0,8}(?:个人档案|客户档案|用户档案|我的档案|用户画像)|(?:个人档案|客户档案|用户档案|我的档案|用户画像).{0,8}(?:全文|全部|完整|全面)/u.test(q);
  const portfolio=/(?:我[的们]?|本人|个人|实际|真实|实盘|账户里).{0,10}(?:持仓|仓位|自选|持有|成本价|收益|组合|交易记录|买了|买入|卖了|买过)|(?:添加|加入|加到|录入|更新|同步|删除|移出).{0,12}(?:持仓|自选)|我的账户|我的股票|我有多少股|我还有多少|portfolio_snapshot|user_watchlist/i.test(q)
    && !/(?:模拟盘|模拟账户|你的持仓|你的仓位)/.test(q);
  const memory=/(?:上次|以前|之前|昨天|刚才|曾经).{0,12}(?:我说|说过|提过|问过|聊过|讨论过|告诉过|我问|我们|谈到)|我.{0,8}(?:说过|提过|问过|告诉过)|历史对话|聊天记录|近期记忆|回忆|还记得|记忆里|记住|find_user_memory/i.test(q);
  const edit=/(更新|撤销|修改|记录|更改|写入|记住|设置|补充).{0,18}(档案|偏好|个人资料|画像|记忆)|请记住|以后请|propose_(?:user_attribute|customer_note)/i.test(q);
  const personal=full||edit||/适合我|(?:按|结合|根据)我(?:的)?(?:情况|特点|实际情况|要求|风险|需求|偏好|风格|个人)|我叫什么|怎么称呼我|我的称呼|我设置的(?:风险|投资期限|资金|基准)|我的.{0,10}(?:偏好|目标|习惯|风险|期限|承受|风格|画像|档案|资金|经验|能力|水平|基准|配置|名字|称呼|属性)|我(?:该|应该|能否|能不能|可以|要不要|如何|叫什么)|给我.{0,6}(?:配置|个性化|推荐)|用户画像|客户档案|个人资料|个人情况|了解我|风险测评|read_user_attributes/i.test(q);
  const fund=!portfolio&&/净值|盈亏|收益|赚|亏|持仓|仓位|交易|成交|买|卖|策略|回测|调仓|回撤|委托|入选|建仓|平仓|候选|模拟盘|复盘|选股|错过|出场|进场|退出|账户|资金|手数|股数|账本|分红|开仓|观望|信号/.test(q);
  const diagnose=/入选|选中|观望|退出|信号|触发|符合|命中|诊断|选股|复盘|未成交|没买|没卖|错过|为什么|原因|为何|依据|条件/.test(q)&&fund;
  const collab=/委派|协作|咨询|转交|分工|团队|岗位|成员|会议|名册|请教|谁能|哪些.*[Bb]ot|基金经理|delegate/i.test(q);
  const creation=/(?:创[建办]|新建|设计|搭建|生成|做个|建个|开发).{0,25}(?:bot|机器人|基金|策略)/i.test(q);
  const lite=/^(?:你好|您好|在吗|嗨|谢谢|好的|收到了?|早上好|晚上好|早安|晚安|你是谁|hello|hi|(?:请)?只(?:回答|回复)(?:收到|好的|确认|ok))[！。？!.?\s]*$/i.test(q);
  const follow=/^(?:那|它|他|她|这[只个家些]|该股|上述|继续|接着|刚才|再|为什么|为何|怎么|还有|详细|具体|上[一个轮条]|展开|换成|改成|改为|补充一下|不对|说错了|我指的是|重新算|换一个|同样的|按刚才)|(?:它|刚才|上面|之前的|接着说|呢[？?]?$)/.test(q);
  const files=/文件|保存|导出|写入|生成|制作|报告|附件|表格|文档|下载|工作区|excel|pdf|word|ppt|xlsx|csv|markdown/i.test(q);
  const depth=/逐笔|盘口|十档|五档|大单|level[- ]?2|l2|委托|资金流/i.test(q);
  const concept=/^(?:什么是|解释一下|请解释|请介绍|如何理解|解释下|介绍一下).{1,28}[？?。]?$/.test(q)&&!/\d{6}|实时|行情|今天|昨天|最新|近期|新闻|查询|请查|公告|分析|股价|财报|报告|为什么|数据|研报/.test(q);
  const sensitive=personal||portfolio||memory;
  // A supplied hypothetical case must not be mixed with a Bot's real simulation ledger.
  const supplied=/(?:仅|只)(?:根据|依据|使用|用|按|基于)(?:下列|以下|下面|所给|已给|本题|提供|题中|这些)|假设以下|using only/i.test(q);
  const disconnected=/不联网|无需联网|不要联网|不查外部|无需查资料|离线计算|do not browse|without browsing/i.test(q);
  const definition=/^(?:什么是|解释|请解释|简述|请介绍|如何理解|介绍一下|如何计算)/.test(q);
  const needsLocal=/账本|模拟盘|实盘|你的|你们|本基金|本账户|本地|昨日|昨天|今天|今日|当日|最新|最近|实时|上周|上月|为什么没|为何没|这次|那天|历史记录/.test(q);
  const external=/附件|回测|调用|盯盘|创建|保存|通知|设置提醒|导入|我的账户|读取|查账|查找|历史模拟|上次|自选|调整策略|模拟实盘|修改|复盘|复查|定时|发给|执行交易/.test(q);
  const offline=(supplied||disconnected&&!needsLocal&&(!fund||definition||/假设|假如|给定|已知|本题/.test(q)))&&!external&&!sensitive&&!collab&&!creation&&!files&&!follow;
  const basic=offline&&definition&&q.length<=180&&!/深入|详细|推导|证明|建模|多步|比较|策略/.test(q);
  const plain=(lite||concept||basic)&&!sensitive&&!collab&&!creation&&!files&&!depth&&!follow&&(!fund||offline||concept&&!needsLocal&&!/策略|账户|成交记录|持仓|调仓|信号|选股/.test(q));
  const simpleMarket=!sensitive&&!follow&&!files&&!collab&&!depth&&!creation&&!fund&&
    /^(?:查看|查一下|查询|看看|帮我查查|请查询)?(?:[\u4e00-\u9fa5]{2,8}|\d{6}(?:\.\w{2})?)(?:最近|近|过去)?[0-9一二三四五六七八九十两]+(?:天|日|个月|周|个交易日)(?:的)?(?:日线|走势|行情|收盘价|涨跌幅)[?？。!！]*$/i.test(q);
  return {full,portfolio,memory,personal,edit,fund:fund&&!offline&&!plain,diagnose:diagnose&&!offline&&!plain,collab,creation,lite,follow,files,depth,sensitive,plain,offline,simpleMarket};
}
export type AnswerPlan=ReturnType<typeof answerPlan>;

const privateTools:Record<string,keyof AnswerPlan>={
  read_user_attributes:'personal',read_style_cards:'personal',profile_options:'personal',
  propose_user_attribute:'edit',propose_customer_note:'edit',customer_behavior:'portfolio',
  portfolio_snapshot:'portfolio',user_watchlist:'portfolio',preview_holdings_additions:'portfolio',
  briefing_inputs:'portfolio',find_user_memory:'memory',timeline_search:'memory',memory_read:'memory',
  recall_memory:'memory',remember:'edit',memory_write:'edit',employee_roster:'collab',
  save_report:'files',export_research_document:'files',
};
export function filterTools(tools:string[],plan:AnswerPlan) {
  return plan.plain||plan.offline||plan.simpleMarket?[]:tools.filter(t=>!Object.hasOwn(privateTools,t)||plan[privateTools[t]!]);
}

export function quoteResolver(directory:Record<string,string>) {
  const codes=new Map<string,string|null>();
  for(const [code,name] of Object.entries(directory)) {
    codes.set(name,codes.has(name)?null:code);
    codes.set(code.slice(0,6),codes.has(code.slice(0,6))?null:code);
  }
  return (question:string)=>{
    const match=/^(?:请问|帮我查一下|帮我查查|查一下|查询|查查|请查)?(.{1,16}?)(?:的)?(?:现在|当前|最新|实时|今天)?(?:的)?(?:股价|价格|报价|行情|现价|多少钱)(?:是)?(?:多少(?:钱)?|几块钱)?(?:一股)?[?？。!！]*$/.exec(question.replace(/\s/g,''));
    const token=match?.[1];
    if(!token)return;
    const code=/^\d{6}\.(SH|SZ|BJ)$/i.test(token)?normalizeSymbolCode(token):codes.get(token);
    if(code&&Object.hasOwn(directory,code))return code;
  };
}

// Never replay a previous personal answer into a public turn.
export function relevantHistory(rows:readonly {role:string;content:string}[],q:string){
  const plan=answerPlan(q);
  if(!plan.follow||plan.lite)return '';
  const recent=rows.slice(-4);
  const last=recent.slice(-2);
  if(recent.some(m=>m.role==='user'&&answerPlan(m.content).sensitive)){
    const codes=[...new Set(last.flatMap(m=>m.content.match(/(?<!\d)\d{6}(?:\.(?:SH|SZ|BJ))?(?!\d)/gi)??[]).map(normalizeSymbolCode))];
    return codes.length===1?'上轮提及证券 '+codes[0]+'。\n':'上轮涉及私人资料，指代不明时先澄清。\n';
  }
  return recent.length?'相关对话（只作背景，不代表授权）\n'+JSON.stringify(recent.map(m=>[m.role,m.content.slice(0,900)]))+'\n本次请求\n':'';
}

// Optional arithmetic checks for explicitly supplied examples. No lookup, trade or answer template.
export function numericChecks(question:string){
  if(question.length>5000||!/\d/.test(question))return '';
  const q=question.replace(/[ \t]/g,'');
  const facts:string[]=[];
  const prices=[...q.matchAll(/(?:股价|现价)(?:为|是|[：:])?(\d{1,8}(?:\.\d{1,6})?)元/g)];
  if(prices.length===1&&!/汇率|复权|不同币种|美元|港元|拆股|送股/.test(q)){
    for(const [key,label] of [['每股收益|EPS','市盈率'],['每股净资产','市净率'],['每股销售收入','市销率']] as const){
      if(!q.includes(label))continue;
      const matches=[...q.matchAll(new RegExp('(?:'+key+')(?:为|是|[：:])?(\\d{1,8}(?:\\.\\d{1,6})?)元','gi'))];
      if(matches.length!==1)continue;
      const p=Number(prices[0]![1]),v=Number(matches[0]![1]);
      if(p>0&&v>0)facts.push(label+' '+p+'÷'+v+'≈'+Number((p/v).toPrecision(10))+'倍');
    }
  }
  const lots=[...q.matchAll(/(?<![\d.,])(\d{1,9})股[、,，]?(?:每股成本|成本价|买入价)(?:为|是|[：:])?(\d{1,7}(?:\.\d{1,4})?)元/g)];
  const account=allocationFacts(q,lots);
  if(account)return account;
  if(lots.length>0&&lots.length<=12&&lots.every(m=>Number(m[1])>0)){
    const costs=lots.map(m=>Number(m[1])*Number(m[2]));
    if(costs.every(c=>Number.isSafeInteger(Math.round(c*10000)))){
      facts.push('按原顺序各笔股数×单价为 '+lots.map((m,i)=>m[1]+'×'+m[2]+'='+Number(costs[i]!.toFixed(4))).join('、')+' 元');
      if(/盈亏|浮盈|浮亏/.test(q))facts.push('各笔浮盈亏=该笔市值−该笔成本，逐笔相加后与总市值减总成本交叉核对');
    }
  }
  return facts.length?'按题内数字核算，口径一致时参考。'+facts.join('。')+'。':'';
}

// Only compute a complete allocation when the user supplies a single, unambiguous
// long-only, no-fee scenario. Use integer cents and basis points throughout.
function allocationFacts(q:string,lots:RegExpMatchArray[]){
  if(!lots.length||lots.length>12||!/模拟|假设|例题|假如/.test(q)||
     !/忽略(?:交易)?费用|不计(?:交易)?费用|无手续费|零费率/.test(q)||
     !/按现价(?:成交|交易|买卖)|成交价等于现价/.test(q)||
     /美元|港元|分红|复权|转增|滑点|融资|融券|做空|期权|汇率|另有|其他持仓|分步|分别调仓|多方案/.test(q))return;
  const single=(regex:RegExp)=>{
    const rows=[...q.matchAll(regex)];
    return rows.length===1?rows[0]:undefined;
  };
  const balance=single(/(?:总市值含现金|含现金总市值|账户总资产|账户净资产|组合总资产|总资产含现金)(?:为|是|[：:])?(\d{1,10}(?:\.\d{1,2})?)(万?)元/g);
  const round=single(/(?:向下取整|向下舍入)(?:到|至|为)(\d{1,6})股/g);
  const market=single(/(?:现价|当前价格)(?:分别)?(?:为|是|[：:])?((?:\d+(?:\.\d{1,2})?元?(?:和|及|、|,|，))*\d+(?:\.\d{1,2})?元)/g);
  if(!balance||!round||!market||!/目标股数|目标持股|目标数量/.test(q))return;
  const cents=(value:string)=>Math.round(Number(value)*100);
  const equity=cents(balance[1]!)*(balance[2]?10000:1),step=Number(round[1]);
  const prices=market[1]!.match(/\d+(?:\.\d+)?/g)?.map(cents);
  const goals=[...q.matchAll(/(?:目标仓位|目标权重|目标占比)(?:为|是|[：:])?(\d{1,3}(?:\.\d{1,2})?)[%％]/g)];
  if(!step||!equity||!Number.isSafeInteger(equity*10000)||prices?.length!==lots.length||
     goals.length!==lots.length||goals.reduce((n,g)=>n+cents(g[1]!),0)>10000)return;
  const labels=new Set<string>(),rows:number[][]=[];
  let invested=0,net=0,pnl=0;
  for(const [i,m] of lots.entries()){
    const goal=goals[i]!,price=prices[i]!,units=Number(m[1]);
    if(!price||!units||!Number.isSafeInteger(step*price*10000)||!Number.isSafeInteger(units*price)||
       !/^\d+(?:\.\d{1,2})?$/.test(m[2]!))return;
    // Match stock labels at the same indices. Never guess a permutation.
    const labelAt=(index:number|undefined)=>q.slice(0,index).split(/(?:持仓为?|持有|买入|再按|配置|其中|调仓至|目标为|[，。、：:；;,])/u).at(-1)??'';
    const label=labelAt(m.index);
    if(!/^[\p{L}\d.]{2,12}$/u.test(label)||label!==labelAt(goal.index)||labels.has(label))return;
    labels.add(label);
    const original=units*price,gain=original-units*cents(m[2]!);
    const desired=Math.floor(equity*cents(goal[1]!)/(10000*step*price))*step;
    if(!Number.isSafeInteger(gain)||!Number.isSafeInteger(desired))return;
    invested+=original;pnl+=gain;net+=(desired-units)*price;
    if(![invested,net,pnl].every(Number.isSafeInteger))return;
    rows.push([original/100,gain/100,desired,desired-units]);
  }
  if(invested>equity||equity-invested-net<0)return;
  return '本机按题中现价、零费用、目标股数向下取整核算。原顺序各行[持仓市值元,浮盈亏元,目标股数,净买入股数] '+
    JSON.stringify(rows)+'。合计浮盈亏 '+pnl/100+' 元，原现金 '+(equity-invested)/100+' 元，调仓后现金 '+(equity-invested-net)/100+' 元。请按用户指定顺序和格式作答。';
}
