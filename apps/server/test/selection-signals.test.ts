import {describe,expect,it} from 'vitest';
import type {WaveStock} from '../src/api/protocol.js';
import type {FundStrategy} from '../src/strategies/catalog.js';
import type {FundDay,Position} from '../src/strategies/fund.js';
import {projectSelection,type SignalSource} from '../src/strategies/selection-signals.js';
import {planText} from '../src/strategies/selection-plan.js';
import {marketLists,publicScreen,workbenchRows} from '../src/strategies/market-selection.js';

const date='2026-01-09',day={date,gaps:[],trades:[],omissions:[],positions:[],evidence:[],equity:10000} as unknown as FundDay;
const code='600001.SH',name='测试样本';
const spec={id:'clone',title:'测试规则',cadence:'daily',reviewFocus:{metrics:{px:'价格'}},
  mechanical:{version:'v1',metrics:{px:{kind:'close'}},observe:[{left:'px',op:'gt',right:0}],
    buy:[2,3,4,5,6].map(right=>({left:'px',op:'gt',right})),sell:[2,1].map(right=>({left:'px',op:'lte',right}))}} as unknown as FundStrategy;
const base:SignalSource={spec,days:[day],calendar:[date,'2026-01-12'],now:new Date('2026-01-12T09:40:00+08:00'),
  live:undefined,prior:undefined,minute:undefined,transitions:undefined,version:'v1',daily:'',running:true};
const stock=(px:number|null):WaveStock=>({name,code,round:1,price:px,change:null,volumeRatio:null,gap:null,
  events:['观察'],evidence:{mechanicalMetrics:{px}}});
const position={name,code,bought:date,close:2,cost:250,shares:100,trend:'持有',factor:1} as Position;

describe('workbench signals, independently of order authorization',()=>{
  it('compiles the same templates for clones, changing the digest with the rule',()=>{
    const value=JSON.parse(planText(spec));
    expect(value.plans.match).toBe('all');
    expect(value.plans.signals).toHaveLength(5);
    expect(value.sell.signals).toHaveLength(2);
    expect(planText({...spec,id:'other'})).toBe(planText(spec));
    const changed=structuredClone(spec);
    changed.mechanical!.buy[0]!.right=12;
    expect(JSON.parse(planText(changed)).rule).not.toBe(value.rule);
    changed.mechanical!.buy=[];
    expect(()=>planText(changed)).toThrow('工作台');
  });
  it('keeps partial evidence in research and lists only five of five even with an account restriction',()=>{
    for(const [px,n] of [[null,0],[2,0],[2.5,1],[7,5]] as const){
      const s=stock(px);
      const out=projectSelection({...base,running:false},publicScreen([s,s]),[s],[],[],[]);
      expect(out.research).toHaveLength(1);
      expect(out.research[0]?.proof).toMatchObject({hits:n,total:5,order:'尚未下单'});
      expect(out.plans).toHaveLength(n===5?1:0);
      if(n===5)expect(out.plans[0]?.proof.next).toContain('模拟账户');
      if(px===null)expect(out.research[0]!.proof.checks[1]?.passed).toBeNull();
    }
  });
  it('exports the full workbench order including blocked plans, without checks or private notes',()=>{
    const stocks=Array.from({length:26},(_,i)=>({...stock(i===0?2.5:7),code:String(600001+i)+'.SH',reason:'本机笔记'}));
    const report={id:'clone',version:'v1',last:{date,snapshot:undefined,positions:[],pending:[],evidence:stocks},trades:[]};
    const reader=()=>({date,stocks:publicScreen(stocks)});
    const context={...base,running:false};
    const data=marketLists(report,reader,undefined,context);
    for(const group of ['plans','research'] as const){
      const pages=[0,1].flatMap(page=>workbenchRows(report,reader,new URLSearchParams({group,page:String(page)}),undefined,context).rows);
      expect(data[group].map(x=>x.code)).toEqual(pages.map(x=>x.code));
    }
    expect(data.plans).toHaveLength(25);
    expect(data.plans[0]).toMatchObject({hits:5,total:5,category:'买入受限',price:7});
    expect(JSON.stringify(data)).not.toMatch(/proof|checks|reason|本机笔记/);
  });
  it('does not replace missing or failing checks with a confirmed event or a pending order',()=>{
    const o={name,code,side:'买入',signal:date,reason:'已委托'} as const;
    const run=(px:number|null)=>{
      const s={...stock(px),events:['可买入']};
      return projectSelection(base,publicScreen([s]),[s],[],[o],[]);
    };
    expect(run(null).plans).toHaveLength(0);
    expect(run(6).plans).toHaveLength(0);
    expect(run(7).plans[0]).toMatchObject({category:'待执行',proof:{hits:5,total:5}});
  });
  it('uses real native checks and requires each enabled wave filter and each composite vote',()=>{
    const check=(label:string,passed:boolean|null)=>({stage:'买入' as const,label,passed,actual:null,threshold:null});
    const native={...spec,mechanical:undefined,executor:'example'} as unknown as FundStrategy;
    const run=(strategy:FundStrategy,entryChecks:WaveStock['entryChecks'])=>{
      const s:WaveStock={...stock(10),events:['启动','可买入'],entryChecks:entryChecks??[]};
      return projectSelection({...base,spec:strategy},publicScreen([s]),[s],[],[],[]).plans;
    };
    expect(run(native,[])).toHaveLength(0);
    expect(run(native,[check('A',true),check('B',null)])).toHaveLength(0);
    expect(run(native,[check('A',true),check('B',true),check('C',true)])).toHaveLength(1);
    const wave={...native,executor:'zhushenglang',nativeParameters:{minimumTrendScore:80}};
    expect(run(wave,[])).toHaveLength(0);
    expect(run(wave,[check('主升浪趋势评分',true)])).toHaveLength(1);
    const combined={...native,composite:{components:[{label:'甲'},{label:'乙'}]}} as unknown as FundStrategy;
    const votes=[check('甲 · 入场有效票（50 分）',true),check('乙 · 入场有效票（50 分）',true)];
    expect(run(combined,votes.slice(0,1))).toHaveLength(0);
    expect(run(combined,votes)).toHaveLength(1);
    votes[1]!.passed=false;
    expect(run(combined,votes)).toHaveLength(0);
  });
  it('includes partial exits only while held, combines an order once, and removes closed positions',()=>{
    const o={name,code,side:'卖出',signal:date,reason:'仓位调整'} as const;
    const ctx={...base,days:[{...day,positions:[position]}]};
    const read=(px:number,held:boolean,order:boolean)=>{
      const s=stock(px);
      return projectSelection(ctx,publicScreen([s]),[s],[],order?[o]:[],held?[position]:[]);
    };
    expect(read(3,true,false).sell).toHaveLength(0);
    expect(read(2,true,false).sell[0]?.proof).toMatchObject({hits:1,total:2,order:'尚未下单'});
    expect(read(1,true,true).sell).toHaveLength(1);
    expect(read(1,true,true).sell[0]?.proof.order).toContain('仓位调整');
    expect(read(2,false,true).sell).toHaveLength(0);
    expect(read(7,true,false).plans).toHaveLength(0);
    expect(read(7,true,false).holding).toHaveLength(1);
  });
  it('daily touch evidence cannot masquerade as a timely minute, and excluded boards remain research only',()=>{
    const minute={date:'2026-01-12',minute:580,stocks:new Map([[code,{price:10.9,gain:9,quote:1}]])};
    const ctx={...base,live:{...day,date:minute.date},minute,
      spec:{...spec,intraday:{version:'morning-v1',limitDays:5,start:576,last:599,gainAbove:8,volumePct:10,minRatio:1,pullPct:1,devPct:2,minScore:.5}} as FundStrategy};
    const watch={code,name,date,category:'主板观察',price:10,reason:'触板',evidence:{mechanicalMetrics:{touchCount:1,limitPrice:11}}};
    const read=(source:SignalSource,category='主板观察')=>projectSelection(source,[],[],[{...watch,category}],[],[]);
    expect(read(ctx).research[0]?.proof).toMatchObject({hits:1,total:7});
    expect(read(ctx).plans).toHaveLength(0);
    const full={...ctx,minute:{...minute,stocks:new Map([[code,{price:10.9,gain:9,index:1,volume:12,ratio:1,pull:.3,dev:1,support:1,seal:.7}]])}};
    expect(read(full).plans[0]).toMatchObject({price:10.9,proof:{hits:7,total:7}});
    expect(read({...full,now:new Date('2026-01-12T09:42:00+08:00')}).plans).toHaveLength(0);
    expect(read(full,'范围外').plans).toHaveLength(0);
    expect(read({...ctx,now:new Date('2026-01-12T10:01:00+08:00')}).plans).toHaveLength(0);
    expect(read({...ctx,live:undefined}).plans).toHaveLength(0);
    expect(read(ctx,'范围外').plans).toHaveLength(0);
    expect(read(ctx,'范围外').research[0]?.proof.state).toBe('仅观察');
    const past={date:minute.date,minute:minute.minute,values:{gain:9,price:10.9,quote:1,prefilter:0}};
    const previous={[code]:past};
    const at=(hm:string)=>new Date(minute.date+'T'+hm+':00+08:00');
    const before=read({...ctx,now:at('08:30'),previous:{[code]:{...past,date}}});
    expect(before.research[0]?.proof).toMatchObject({hits:0,state:'未到时段',lastVerified:{at:date+' 09:40'}});
    expect(before.planInfo).toContain('09:36 至 09:59');
    expect(before.plans).toHaveLength(0);
    for(const [field,expected] of [['missingBar','交易日线'],['missingLimit','涨停价']] as const){
      const evidence={mechanicalMetrics:{referenceReady:0,[field]:20260108,avg5:680,referenceCap:124}};
      const detail=projectSelection({...ctx,minute:undefined},[],[],[{...watch,evidence}],[],[]).research[0]!.proof;
      expect(detail.state).toBe('初筛资料不全');
      expect(detail.next).toContain('2026-01-08');
      expect(detail.next).toContain(expected);
      expect(detail.hits).toBe(0);
    }
    expect(read({...ctx,now:at('09:42'),previous}).research[0]?.proof).toMatchObject({hits:0,state:'信号过期'});
    expect(read({...ctx,minute:undefined}).research[0]?.proof.state).toBe('行情缺失');
    expect(read({...ctx,minute:{...minute,stocks:new Map([[code,past.values]])}}).research[0]?.proof.state).toBe('未过初筛');
    expect(read({...ctx,minute:{...minute,minute:599},now:at('10:00')}).plans).toHaveLength(0);
    expect(read({...ctx,now:at('10:00'),previous}).research[0]?.proof).toMatchObject({hits:0,state:'时段已过',lastVerified:{at:minute.date+' 09:40'}});
    const zero=read({...ctx,minute:{...minute,stocks:new Map([[code,{gain:0,price:10}]])}});
    expect(zero.plans).toHaveLength(0);
    expect(zero.research[0]?.proof.checks.find(c=>c.label==='当日涨幅')?.passed).toBe(false);
    expect(JSON.stringify(before.research[0]?.proof.checks)).not.toContain('待核');
  });
  it('keeps weak-price annual observations independent from actual entry signals',()=>{
    const ctx={...base,spec:{...spec,turnaround:{pbPct:25,discountPct:15,momentumPct:0},nativeParameters:{minimumScore:8}} as FundStrategy};
    const read=(sinceScreen:number,dd252:number)=>projectSelection(ctx,[],[],[{code,name,date,category:'等待估值',price:10,reason:'',
      evidence:{fscore:8,pbSectorPct:.4,mechanicalMetrics:{dd252,sinceScreen,turn:1,return60:.1,reviewOnly:1}}}],[],[]);
    expect(read(.02,.04).research).toHaveLength(0);
    expect(read(-.02,.04).research).toHaveLength(1);
    expect(read(-.02,.04).plans).toHaveLength(0);
    expect(read(-.02,.2).research[0]?.proof).toMatchObject({hits:1,total:3});
    expect(read(-.02,.2).plans).toHaveLength(0);
  });
  it('requires all turnaround checks, keeps old filings restricted and exports the same list',()=>{
    const ctx={...base,spec:{...spec,turnaround:{pbPct:25,discountPct:15,momentumPct:0},nativeParameters:{minimumScore:8}} as FundStrategy};
    const plan=JSON.parse(planText(ctx.spec));
    expect(plan.plans.match).toBe('all');
    expect(plan.sell.match).toBe('any');
    const rows=[0,1,2,3,4,5,6,7,8].map(i=>({code:String(600001+i)+'.SH',name,date,category:'观察',price:10,reason:'',
      evidence:{fscore:8,...(i===8?{}:{pbSectorPct:(i&1) ? .25 : .26}),mechanicalMetrics:{
        dd252:(i&2)||i===8 ? .15 : .14,return60:(i&4)||i===8 ? 0 : .01,sinceScreen:0,turn:1,reviewOnly:1}}}));
    const report={id:'clone',version:'v1',last:{date,snapshot:undefined,positions:[],pending:[],evidence:[]},trades:[]};
    const observation={codes:rows.map(r=>r.code),read:()=>rows};
    const full=projectSelection(ctx,[],[],rows,[],[]);
    expect(full.research.map(r=>r.proof.hits)).toEqual([0,1,1,2,1,2,2,3,2]);
    expect(full.plans).toHaveLength(1);
    expect(full.plans[0]).toMatchObject({code:rows[7]!.code,category:'买入受限',proof:{hits:3,total:3,order:'尚未下单'}});
    expect(full.plans[0]?.proof.next).toContain('新财报资格');
    const desk=workbenchRows(report,()=>undefined,new URLSearchParams({group:'plans'}),observation,ctx);
    const market=marketLists(report,()=>undefined,observation,ctx);
    expect(desk.counts).toMatchObject({research:9,plans:1,ordered:0});
    expect(market.plans).toMatchObject([{code:rows[7]!.code,category:'买入受限',hits:3,total:3}]);
    const source=rows[7]!;
    const fresh={...stock(10),evidence:{...source.evidence,knownAt:date,mechanicalMetrics:{...source.evidence.mechanicalMetrics,reviewOnly:0}}};
    const read=(s:WaveStock)=>projectSelection(ctx,[{code,name,detail:s,qualified:true}],[s],[],[],[]);
    expect(read(fresh).plans[0]?.category).toBe('已达买点');
    expect(read({...fresh,evidence:{...fresh.evidence,pbSectorPct:.4}}).plans).toHaveLength(0);
  });
  it('separates trading restrictions from valid price signals in an earnings watch',()=>{
    const ctx={...base,spec:{...spec,mechanical:{...spec.mechanical!,version:'v17',metrics:{w17_gate:{kind:'close'}}}} as FundStrategy};
    const s=stock(10);
    s.evidence={adjusted:10,target:16,mechanicalMetrics:{growth:.6,room:.6,event_day:20260108,w17_ready:1,regime:1,cold:1,
      event_age:1,avg:9,prev:11,previous5:12,relative10:-.1}};
    const out=projectSelection(ctx,publicScreen([s]),[s],[],[],[]);
    expect(out.research[0]?.proof).toMatchObject({hits:1,total:4,order:'尚未下单'});
    expect(out.plans).toHaveLength(0);
    s.evidence.adjusted=12;
    expect(projectSelection(ctx,publicScreen([s]),[s],[],[],[]).plans).toHaveLength(0);
    s.evidence.mechanicalMetrics!.relative10=0;
    const full=projectSelection(ctx,publicScreen([s]),[s],[],[],[]);
    expect(full.plans[0]).toMatchObject({category:'买入受限',proof:{hits:4,total:4}});
    expect(full.plans[0]?.proof.next).toContain('市场环境');
    s.evidence.adjusted=17;
    expect(projectSelection(ctx,publicScreen([s]),[s],[],[],[]).research).toHaveLength(0);
  });
});
