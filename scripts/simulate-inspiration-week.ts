// Run with apps/server/node_modules/.bin/tsx. Uses only synthetic user/evidence data.
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from '../apps/server/src/store/index.js';
import {EventBus} from '../apps/server/src/events/index.js';
import {NotificationService} from '../apps/server/src/notifications/service.js';
import {CodexSubscription} from '../apps/server/src/settings/codex-subscription.js';
import {watchInboxUnread} from '../apps/server/src/watches/inbox.js';
import {Inspiration,roles,type Role,type Fact} from '../apps/server/src/inspiration/service.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const dir=mkdtempSync(join(resolve(process.argv[2]||tmpdir()),'主动启发性提醒-七日验收-'));
const home=process.env.CHIVES_SIM_MODEL_HOME;
if(!home)throw Error('请指定现有模型授权目录 CHIVES_SIM_MODEL_HOME');
const model=process.env.CHIVES_SIM_MODEL||'gpt-6.2-sol';
const client=new CodexSubscription(dir,home);
const store=Store.open(dir),bus=new EventBus();
let now=new Date();
const notifications=new NotificationService({store,bus,now:()=>now});
type Row=[number,number,Role[],string,string,string];
const cases:Row[]=[
 [0,0,['ceo','cro'],'分歧','工作计划','上次会议约定周一比较两个组合方案。研究员和风控对共同客户暴露采用了不同口径，尚未统一。同一模拟组合，三只股票的客户集中度数据均已齐备。'],
 [0,0,['cio'],'冷链','公开机会','模拟交易所公告汇总：栖泉设备冷链改造线已验收，本季首笔设备款1800万元到账，为其上季冷链业务收入的20%。云棠温控公告同类改造线亦获验收，首款900万元到账。两家均未披露新增订单毛利率；项目验收可核，下一季能否再得订单未知。'],
 [0,1,['analyst','cio','ceo'],'青岑订单','订单阶段','青岑智造公告：北线设备已通过客户验收，合同没有披露付款时间，尚不能确认收款。'],
 [1,0,['analyst','cio','cro'],'青岑订单','转载','另一家媒体复述昨天北线设备客户验收公告，新增采访没有给出付款或到账信息。'],
 [1,1,['trader'],'溪桥技术','已收线','自选溪桥材料周二14:30至14:35的5分钟K线收在21.30元，首次站上21.20元整理区上沿，量为近五根均量的1.6倍；尚未出现回踩。此前未发过此信号。'],
 [2,0,['cro','analyst'],'共同客户','组合风险','虚构蓝河工业披露削减采购。模拟持仓青岑智造、禾屿电气最近年报都将蓝河列为第一大客户；对蓝河当期订单的具体依赖比例尚待核对。'],
 [2,1,['analyst','cio','ceo'],'青岑订单','回款进展','青岑智造新增公告明确：北线设备收到首期验收款1200万元，尾款仍须通过质保期。'],
 [3,0,['cio'],'库存周转','公开机会','模拟行业协会月报及两家公司业绩会：云棠温控与桥湾机械经销商库存分别从72天下降到46天、从64天下降到41天，已连续两个月下降；两家新披露经销商补单增长18%和12%，终端零售数据尚未公布。'],
 [3,1,['trader','cro'],'溪桥技术','信号失效','自选溪桥材料周四14:55到15:00的5分钟K线收于20.96元，跌回原21.20元整理区上沿以下。此前放量突破未能守住。'],
 [4,0,['analyst','cro'],'禾屿现金流','财报','禾屿电气季报：经营现金流转正，应收账款仍在增长。附注显示本季度客户预收款增加，尚无应收账龄改善信息。'],
 [4,1,['ceo'],'复盘','工作计划','用户上周为模拟操作设了先写失效条件的规则。本周三条模拟决策记录中，两条事前留下失效条件，另一条只有下单后的解释；三条现在均可回看。'],
 [5,0,['analyst','cro'],'禾屿现金流','周末转载','周末摘要再次摘录禾屿季报的预收款与现金流数字，没有新披露。'],
 [6,1,['ceo','analyst'],'预定调研','工作计划','自选望津仪器今天发出下周三公开业绩说明会通知，问题征集周二晚截止。用户在此前研究笔记留下一个未解问题：新线是否已有付费客户。'],
];
const roleNames={ceo:'总经理',cio:'投研总监',cro:'风控总监',trader:'盯盘交易员',analyst:'个股研究员'};
const events=cases.map(([d,s,owners,story,_type,text],i)=>({d,s,owners,fact:{id:'S'+(i+1),story,text,
  at:new Date(Date.UTC(2026,10,23+d,s?7:1,0)).toISOString()} satisfies Fact}));
const context={性质:'全部为隔离验收用虚构资料，不映射真实公司。',模拟持仓:['青岑智造','禾屿电气'],自选:['溪桥材料','望津仪器'],
  用户决定:'青岑北线等回款证据才讨论回款。望津想核实新线有无付费客户。',研究兴趣:'希望投研总监主动从全市场发现新机会，尤其关注工业设备收入兑现，候选无需在自选里。',偏好:'区分已披露与待核实。'};
const counts:Record<string,number>={},rounds:unknown[]=[];
const engine=new Inspiration({store,bus,notifications,repo:root,now:()=>now,active:()=>true,dailyLimit:3,
 persona:bot=>readFileSync(join(root,'bots',bot,'persona.md'),'utf8'),
 brief:async bot=>({context,facts:events.filter(e=>e.owners.includes(bot)&&+new Date(e.fact.at)<=+now&&
   +now-+new Date(e.fact.at)<20*3600000).map(e=>e.fact)}),
 call:async(bot,instructions,input)=>{
   counts[bot]=(counts[bot]??0)+1;
   for(let i=0;;i++){try{
     const res=await client.complete(model,instructions,JSON.stringify(input),{reasoningEffort:'low'},bot);
     return JSON.parse(res.text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g,''));
   }catch(e){if(i===1)throw e;}}
 }});
console.log('验收目录',dir);
for(let day=0;day<7;day++)for(let slot=0;slot<2;slot++){
 now=new Date(Date.UTC(2026,10,23+day,slot?8:2));
 const results=await engine.run(String(slot));
 rounds.push({at:now.toISOString(),results});console.log(now.toISOString(),JSON.stringify(results));
 writeFileSync(join(dir,'审阅记录.json'),JSON.stringify({model,counts,rounds},null,2));
}
const messages=store.db.prepare("SELECT m.bot_id,m.created_at,m.content,t.title FROM messages m JOIN tasks t ON t.id=m.task_id WHERE t.origin='inspiration' ORDER BY m.created_at,m.rowid").all();

if(watchInboxUnread(store.db)!==0||notifications.list({limit:100}).length!==messages.length||Number(store.db.prepare('SELECT count(*) n FROM advice_items').get()?.n)!==messages.length)throw Error('隔离收件箱数量不一致');
const report=['# 主动启发性提醒 · 隔离七日投递实录','',
 '模拟时段为 2026 年 11 月 23 日至 29 日，北京时间每日检查两次，每日最多三条仅用于验收。所有公司、持仓、决策与消息来源均为虚构。岗位和审阅模型实际调用 '+model+'。下列正文逐条从隔离会话消息表读取。',''];
for(const m of messages){const bj=new Date(Date.parse(String(m.created_at))+8*3600000).toISOString().slice(5,16).replace('T',' ');
 report.push('## '+bj+'　'+roleNames[m.bot_id as Role]+' · '+m.title,'',String(m.content),'');}
report.push('## 投递核对','',roles.map(r=>roleNames[r]+' '+messages.filter(m=>m.bot_id===r).length+' 条').join('，')+'。',
 'Dock 通知 '+store.db.prepare("SELECT count(*) n FROM notifications WHERE inbox_kind='inspiration'").get()?.n+' 条，Dock 盯盘分析 '+watchInboxUnread(store.db)+' 条。五个岗位均可从各自的请示及建议定位会话原文。');
writeFileSync(join(dir,'七日实际消息.md'),report.join('\n')+'\n');store.close();
