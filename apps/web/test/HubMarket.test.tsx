import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {HubMarket} from '../src/components/HubMarket';
const mk=(n:number)=>({bot_id:'b'+n,name:'作品'+n,source:{id:'a'+n,publisherId:'chives',release:'1.0.0'},portrait:'man-01',strategy:'ma',
 offerId:String(n),pricingVersion:'free-v1',title:'动量',summary:'简介',clones:n,metrics:n?{nav:1,year:n/100}:null});
const list={asOf:'2026-12-16',viewer:'trial',total:12,eligible:11,rows:Array.from({length:12},(_,i)=>mk(i)),titles:{year:'年度王者',clones:'人气之王'}};
const groups=[{label:'全部',strategies:null}];
afterEach(()=>{cleanup();localStorage.clear();vi.unstubAllGlobals();});
it('年度前十、空样本、全榜和版本资料',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.includes('?id=')?{days:[],versions:[{version:'1.0.0',published_at:'2026-12-16'}],guide:'策略说明'}:list)));
 const {container}=render(<HubMarket initial={list} groups={groups} onEnter={()=>{}}/>);
 await screen.findByText('查看全部排名');
 expect(screen.queryByText(/业绩截至/)).toBeNull();
 expect(screen.getAllByText('年度盈利')).toHaveLength(11);
 expect(container.querySelectorAll('.hub-grid')[1]?.querySelector('.hub-score')?.textContent).toBe('年度盈利0.00%待核验');
 expect(container.querySelectorAll('[data-gold="true"]')).toHaveLength(10);
 expect(container.querySelectorAll('.hub-grid')[0]?.children).toHaveLength(10);
 fireEvent.click(screen.getByText('查看全部排名'));
 expect(container.querySelectorAll('.hub-grid')[0]?.children).toHaveLength(11);
 fireEvent.click(screen.getByText('人气之王'));
 fireEvent.click((await screen.findAllByText('作品11'))[0]!);
 await waitFor(()=>expect(screen.getByText('尚无已核验的结算记录')).toBeTruthy());
 expect(screen.getByText('1.0.0 · 2026-12-16')).toBeTruthy();
});
it('发布弹窗只提交选中作品，待审核不显示已发布',async()=>{
 const rows=['甲','乙'].map(id=>({id,name:id,release:'1.0.0',digest:'digest'+id,ready:true}));
 const request=vi.fn(async(url:string,options?:RequestInit)=>Response.json(url.endsWith('fund-publish')?
  options?.method==='POST'?{status:'pending'}:{signedIn:true,rows}:list));
 vi.stubGlobal('fetch',request);
 render(<HubMarket initial={list} groups={groups} onEnter={()=>{}}/>);
 expect(screen.queryByText('导入 Bot ZIP')).toBeNull();
 expect(screen.queryByText('我的发行')).toBeNull();
 fireEvent.click(screen.getByText('发布Bot'));
 fireEvent.click((await screen.findAllByText('发布到Bot市场'))[1]!);
 await screen.findByText('已提交，待审核');
 expect(request).toHaveBeenCalledWith('/api/settings/desk/fund-publish',expect.objectContaining({method:'POST',body:JSON.stringify({id:'乙',digest:'digest乙'})}));
 fireEvent.click(screen.getByLabelText('关闭'));
 expect(screen.queryByRole('dialog')).toBeNull();
});
it('全榜可追加后页，按作品收藏，保存条件仅归当前用户',async()=>{
 const first={...list,total:103,eligible:103,rows:Array.from({length:100},(_,i)=>mk(103-i))};
 const request=vi.fn(async(url:string)=>{
  const query=new URL(url,'http://test').searchParams;
  return Response.json(query.has('saved')?{...list,total:1,eligible:1,rows:[mk(1)]}:
   query.get('offset')==='100'?{...first,rows:[mk(3),mk(2),mk(1)]}:first);
 });
 vi.stubGlobal('fetch',request);
 const view=render(<HubMarket initial={first} groups={groups} onEnter={()=>{}}/>);
 fireEvent.click(await screen.findByText('查看全部排名'));
 fireEvent.click(screen.getByText('继续查看排名 · 100/103'));
 await screen.findByText('作品1');
 expect(view.container.querySelectorAll('article')).toHaveLength(103);
 fireEvent.click(screen.getAllByText('收藏')[102]!);
 fireEvent.click(screen.getByText('我的收藏 · 1'));
 await waitFor(()=>expect(view.container.querySelectorAll('article')).toHaveLength(1));
 expect(request.mock.calls.at(-1)?.[0]).toContain('saved=b1');
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'动量'}});
 fireEvent.click(screen.getByText('保存筛选'));
 expect(localStorage.getItem('hub/trial/filters')).toContain('动量');
 view.unmount();
 render(<HubMarket initial={{...list,viewer:'other'}} groups={groups} onEnter={()=>{}}/>);
 expect(screen.getByText('我的收藏 · 0')).toBeTruthy();
 expect(screen.queryByText('已保存 · 1')).toBeNull();
});
it('自建策略按实际执行规则分类，按百分数提交区间下限',async()=>{
 const request=vi.fn<(url:string)=>Promise<Response>>(async()=>Response.json({...list,rows:[{...mk(11),strategy:'private',family:'ma'}]}));
 vi.stubGlobal('fetch',request);
 render(<HubMarket initial={list} groups={[...groups,{label:'趋势跟随',strategies:new Set(['ma'])}]} onEnter={()=>{}}/>);
 fireEvent.click(screen.getByText('趋势跟随'));
 fireEvent.change(screen.getByLabelText('近一年最低 %'),{target:{value:'11'}});
 await screen.findAllByText('作品11');
 const url=new URL(request.mock.calls.at(-1)![0],'http://test');
 expect(url.searchParams.get('strategy')).toBe('ma');
 expect(url.searchParams.get('year')).toBe('11');
 fireEvent.click(screen.getByText('复合策略'));
 await waitFor(()=>expect(request.mock.calls.at(-1)![0]).toContain('strategy=%3Acomposite'));
 expect(screen.queryByText('作品11')).toBeNull();
});
it('重名后保留原安装请求和版本，仅新增本地名称',async()=>{
 const open=vi.fn(),bodies:Record<string,string>[]=[];
 vi.stubGlobal('prompt',vi.fn((question:string)=>question.includes('历史行情')?'3':'试验田'));
 vi.stubGlobal('fetch',vi.fn(async(_url:string,opts:RequestInit)=>{
  if(opts.method!=='POST')return Response.json(list);
  bodies.push(JSON.parse(String(opts.body)));
  return bodies.length===1?Response.json({error:{message:'基金 Bot 中文名已被占用，请换一个名称'}},{status:400}):Response.json({id:'alias_fund'});
 }));
 render(<HubMarket initial={list} groups={groups} onEnter={open}/>);
 fireEvent.click((await screen.findAllByText('一键克隆'))[0]!);
 await waitFor(()=>expect(open).toHaveBeenCalledWith('alias_fund'));
 expect(bodies).toHaveLength(2);
 expect(bodies[1]).toEqual({...bodies[0],name:'试验田'});
});

import {compareDays} from '../src/components/HubCompare';
const close=(day:string,nav:number,benchmark=100)=>({day,nav,benchmark,positions:[],trades:[],rebalance:null});
it('统一起止收盘，排除较早回撤和较晚盈利',()=>{
 const result=compareDays([[close('2025-12-31',4),close('2026-01-05',2),close('2026-01-06',1.8,102)],
 [close('2026-01-05',1),close('2026-01-06',1.12,102),close('2026-01-07',1.3)]],1)!;
 expect(result.short).toBe(true);
 expect(result.start).toBe('2026-01-05');
 expect(result.end).toBe('2026-01-06');
 expect(result.values[0]!.drawdown).toBeCloseTo(.1);
 expect(result.values[0]!.annual).toBeLessThan(0);
 expect(result.values[1]!.gain).toBeCloseTo(.12);
 expect(result.benchmark).toBeCloseTo(.02);
});
it('同日成立支持首日，拒绝错位和中间缺日，指数冲突仅隐藏基准',()=>{
 const a=close('2026-01-05',1),b=close('2026-01-06',1.1),c=close('2026-01-07',1.2);
 expect(compareDays([[a],[a,b]],0)?.values[0]!.gain).toBe(0);
 expect(compareDays([[a,b],[b]],0)).toBeNull();
 expect(compareDays([[a,c],[a,b,c]],0)).toBeNull();
 expect(compareDays([[a,c],[b,c]],0)).toBeNull();
 expect(compareDays([[a,c],[a,{...c,benchmark:110}]],0)?.benchmark).toBeNull();
});
it('榜单不重复显示同一作品，按相同区间重算',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.endsWith('/market-benchmark')?
 {code:'H00985',dates:['2025-12-31','2026-01-05','2026-01-06'],closes:[100,101,102]}:url.includes('?id=')?
 {days:[{...close('2026-01-05',1),previousBenchmark:100},close('2026-01-06',1.05,95)]}:list)));
 render(<HubMarket initial={list} groups={groups} onEnter={()=>{}}/>);
 const buttons=await screen.findAllByText('对比');
 fireEvent.click(buttons[0]!);
 expect(buttons.filter(b=>b.getAttribute('aria-pressed')==='true')).toHaveLength(1);
 fireEvent.click(buttons[1]!);
 await screen.findByText(/含首日盈亏/);
 expect(screen.getAllByText('3.00%')).toHaveLength(2);
 fireEvent.click(screen.getByLabelText('移除 a11@chives'));
 screen.getByText(/再选一个作品/);
});

it('同日起算时包含首日盈亏、首日回撤和同期指数，区间完整时改用窗口基准',()=>{
 const a={...close('2026-01-05',.98,101),previousBenchmark:100};
 const b={...close('2026-01-05',1.01,101),previousBenchmark:100};
 const end=close('2026-01-06',1.02,103);
 const opening=compareDays([[a],[b]],4)!;
 expect(opening.values[0]!.annual).toBeCloseTo(.98**365.25-1,10);
 expect(opening.values[1]!.gain).toBeCloseTo(.01,10);
 expect(opening.benchmark).toBeCloseTo(.01,10);
 const result=compareDays([[a,end],[b,end]],0)!;
 expect(result.values[0]!.gain).toBeCloseTo(.02);
 expect(result.values[0]!.drawdown).toBeCloseTo(.02);
 expect(result.benchmark).toBeCloseTo(.03);
 expect(compareDays([[a,end],[{...b,previousBenchmark:99},end]],0)?.benchmark).toBeNull();
 const last=close('2026-02-04',1.1,110);
 const month=compareDays([[a,end,last],[b,end,last]],3)!;
 expect(month.values[0]!.gain).toBeCloseTo(1.1/.98-1);
 expect(month.benchmark).toBeCloseTo(110/101-1);
});

it('同日榜单变化时重新读取首页，不混用两个版本',async()=>{
 const first={...list,generation:'v1',total:101,eligible:101,rows:Array.from({length:100},(_,i)=>mk(101-i))};
 let changed=false;
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
  if(new URL(url,'http://test').searchParams.get('offset')==='100'){
   changed=true;
   return Response.json({...first,generation:'v2',rows:[mk(1)]});
  }
  return Response.json(changed?{...first,generation:'v2',rows:[mk(102),...first.rows.slice(0,99)]}:first);
 }));
 const view=render(<HubMarket initial={first} groups={groups} onEnter={()=>{}}/>);
 fireEvent.click(await screen.findByText('查看全部排名'));
 fireEvent.click(screen.getByText('继续查看排名 · 100/101'));
 await screen.findByText('作品102',{},{timeout:3000});
 expect(screen.queryByText('作品1')).toBeNull();
 expect(view.container.querySelectorAll('article')).toHaveLength(100);
});
it('年度空榜只显示净盈利参考名次，同分看克隆数，回撤越小越靠前',async()=>{
 const rows=[{...mk(1),metrics:{history:-3,defense:.01}},{...mk(2),metrics:{history:10,defense:.02}},{...mk(3),metrics:{history:10,defense:.03}},mk(0)];
 const sample={...list,total:4,eligible:0,rows,titles:{year:'年度王者',defense:'攻守兼备'}};
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json({...sample,eligible:url.includes('board=defense')?3:0})));
 const {container}=render(<HubMarket initial={sample} groups={groups} onEnter={()=>{}}/>);
 await screen.findByText(/按近一年收益率从高到低排名.*净盈利参考排名/);
 expect(container.querySelector(".hub-score")?.textContent).toBe("年度盈利10.00 元成立以来");
 const cards=()=>Array.from(container.querySelector('.hub-grid')!.querySelectorAll('.hub-title'),n=>n.textContent);
 expect(cards().map(x=>x?.slice(0,6))).toEqual(['第1名作品3','第2名作品2','第3名作品1','未上榜作品0']);
 fireEvent.click(screen.getByRole('button',{name:'攻守兼备'}));
 await screen.findAllByText('近90日回撤');
 expect(cards().map(x=>x?.slice(0,6))).toEqual(['第1名作品1','第2名作品2','第3名作品3']);
});
it('各榜单显示对应指标，用户作品显示用户名，前十金色其余灰色',async()=>{
 const labels={year:'年度盈利',history:'历史盈利',quarter:'季度盈利',month:'近30日盈利',week:'近5日盈利',day:'当日盈利',limits:'5日涨停数',defense:'近90日回撤',income:'近一年分红总额',alpha:'近一年超额收益',steady:'近12月盈利月数',clones:'克隆人数',newcomer:'新星五日盈利'};
 const scores:Record<string,string>={limits:'3只',defense:'2.50%',income:'123.45 元',history:'+3.04%',alpha:'+1.50%',steady:'8个月',clones:'10人'};
 const titles=Object.fromEntries(Object.keys(labels).map(k=>[k,k]));
 const rows=Array.from({length:11},(_,i)=>({...mk(i),nickname:'小林',source:{...mk(i).source,publisherId:'lin'},metrics:{...Object.fromEntries(Object.keys(labels).map(k=>[k,1])),nav:1.03038685,limits:3,defense:.025,income:123.45,steady:8,alpha:.015}}));
 const data={...list,total:11,rows,titles};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(data)));
 const {container}=render(<HubMarket initial={data} groups={groups} onEnter={()=>{}}/>);
 for(const [id,label] of Object.entries(labels)){
  fireEvent.click(screen.getByRole('button',{name:id==='newcomer'?'新星观察':id}));
  await screen.findByText('查看全部排名');
  const intro=container.querySelectorAll('.hub-reference');
  expect(intro).toHaveLength(1);
  expect(intro[0]?.textContent).toMatch(/排名.*。$/);
  expect(container.querySelector('.hub-score')?.textContent).toBe(label+(scores[id]??'+100.00%'));
  expect(container.querySelector('.hub-title span')?.textContent).toContain('作品10 小林');
  expect(container.querySelector('.hub-card > small')).toBeNull();
 }
 fireEvent.click(screen.getByText('查看全部排名'));
 expect(container.querySelectorAll('[data-gold="true"]')).toHaveLength(10);
 expect(container.querySelector('[data-place="11"]')?.getAttribute('data-gold')).toBe('false');
},15000);
it('没有自创作品时直接提供创建入口，管理不在弹窗内',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>Response.json(url.includes('fund-publish')?{signedIn:true,rows:[]}:list)));
 render(<HubMarket initial={list} groups={groups} onEnter={()=>{}}/>);
 fireEvent.click(screen.getByText('发布Bot'));
 expect((await screen.findByText('创建基金 Bot')).getAttribute('href')).toBe('#/settings?tab=strategies&create=fund');
 expect(screen.getByRole('dialog').textContent).not.toContain('账号与审核管理');
});
