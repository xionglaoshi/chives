import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MarketCurve} from '../src/components/MarketCurve';
import {PublicMarket} from '../src/components/PublicMarket';
import {jsonResponse} from './testUtils';

const uid='u_'+'1'.repeat(32),bot='sample_fund',version='a'.repeat(64);
const summary={uid,bot,version,seq:1,name:'风向标',model:'gpt-6.3-astra',provider:'Codex',nickname:'作者甲',
 initial:100,metrics:{annual:0.25,nav:1.2,daily:0,ytd:0,drawdown:0.1},month:0.05,quarter:.06,limits:3,clones:12,followers:9};
afterEach(()=>{cleanup();sessionStorage.clear();vi.unstubAllGlobals();location.hash='';});
function fixture(research?:unknown,ratingStats={},history={}){
 const request=vi.fn(async(input:RequestInfo|URL)=>{
   const url=String(input);
   if(url.endsWith('/status'))return jsonResponse({uid});
   if(url.includes('site-quotes'))return jsonResponse({quotes:[{code:'600519.SH',price:123.45,prev_close:120,quote_time:'2026-12-24T15:00:00+08:00'}]});
   if(url.includes('site-page'))return jsonResponse({cursor:1,bots:[summary],next:null});
   if(url.includes('site-info'))return jsonResponse(summary);
   if(url.includes('site-rating'))return jsonResponse({rating:{version:'CHIVES-1.3',source:'中证全指全收益 H00985 · 中证指数',ledger:1,generated:'2026-12-24T16:00:00+08:00',
     scores:{C:4.2,H:3.3,I:3.4,V:3.6,E:3.8,S:0},stats:{days:490,target:735,months:24,matched:489,
     first:'2024-12-24',last:'2026-12-24',positive:18,annual:30,indexAnnual:10,edge:20,p5:8,p20:12,downDays:200,
     botDown:-.5,indexDown:-1,follows:0,clones:0,limits:[100,20],...ratingStats}}});
   if(url.includes('site-report'))return jsonResponse({annual:{value:.25,total:20,wins:19},daily:{value:null,total:20,wins:0},nav:{value:1.2,total:100000,wins:99999},week:{value:.01,total:3,wins:2}});
   if(url.includes('site-plans'))return jsonResponse({seq:1,total:1,next:null,items:[
     {code:'600519.SH',name:'受限样例',category:'买入受限',hits:1,total:3,signal:'2026-12-30',price:4.78}]});
   if(url.includes('site-'))return jsonResponse({seq:1,items:[],next:null,total:0});
   return jsonResponse({summary:{...summary,...history},state:{positions:[],research:[],curve:[{date:'2026-01-01',equity:100}],journal:{selection:[{name:'示例股',code:'600519.SH',category:'等待买点'},{name:'等候股',code:'600001.SH',category:'等待买点'},{name:'等候股',code:'600001.SH',category:'等待买点'}],orders:[{name:'示例股',code:'600519.SH',side:'买入',budget:10,reason:'回踩确认'}]}},versions:[{version}],package:{research,guide:'## 公开策略示例',strategy:{title:'趋势'}}});
 });
 vi.stubGlobal('fetch',request);
 return request;
}
it('keeps filter values across all boards and changes the score shown in each card',async()=>{
 const request=fixture();
 const {container}=render(<PublicMarket race={false} enter={vi.fn()}/>);
 await screen.findByText(/^风向标@/);
 expect(screen.queryByText(/更多工具/)).toBeNull();
 expect(container.querySelector('.pm-metrics')?.textContent).toContain('基金净值1.2000');
 expect(container.querySelector('.pm-card')?.textContent).not.toContain('120.00%');
 expect(screen.getAllByText('25.00%')).toHaveLength(1);
 fireEvent.change(screen.getByLabelText('全部模型'),{target:{value:'chatgpt'}});
 const grades=['25.00%','1.2000','5.00%','6.00%','3个','10.00%','12次','9次'];
 const tabs=container.querySelectorAll('.portal-tabs button');
 expect(tabs.length).toBe(8);
 for(const [i,t] of Array.from(tabs).entries()){
   fireEvent.click(t);
   await waitFor(()=>expect(container.querySelector('.portal-grade b')?.textContent).toBe(grades[i]));
   expect(container.querySelector('.portal-grade b')?.getAttribute('data-tone')).toBe([0,2,3].includes(i)?'rise':null);
   expect(String(request.mock.lastCall?.[0])).toContain('limit=100');
   expect(String(request.mock.lastCall?.[0])).toContain('family=chatgpt');
 }
 fireEvent.click(screen.getByRole('button',{name:'清空筛选'}));
 expect((screen.getByLabelText('全部模型') as HTMLSelectElement).value).toBe('');
 await waitFor(()=>expect(String(request.mock.lastCall?.[0])).not.toContain('family='));
 fireEvent.click(screen.getByRole('button',{name:'我的'}));
 await waitFor(()=>expect(String(request.mock.lastCall?.[0])).toContain('author='+uid));
 expect(String(request.mock.lastCall?.[0])).toContain('limit=20');
 fireEvent.click(screen.getByText('我的关注'));
 await waitFor(()=>expect(String(request.mock.lastCall?.[0])).toContain('following=1'));
});
it('loads details on demand, shows percentile bars and carries the exact version into creation',async()=>{
 const request=fixture();
 const {container}=render(<PublicMarket race={false} enter={vi.fn()} publicId={uid+'/'+bot}/>);
 expect(screen.queryByText("上报记录与模型用量")).toBeNull();
 expect(screen.queryByText("策略交流与来源")).toBeNull();
 await screen.findByText('当前没有持仓');
 expect(screen.queryByText('研究看板')).toBeNull();
 fireEvent.click(screen.getByText('版本迭代'));
 await screen.findByText('暂无版本记录');
 expect(request.mock.calls.some(([url])=>String(url).includes('site-report'))).toBe(false);
 fireEvent.click(screen.getByText('计划买入'));
 expect(screen.getAllByText('等候股')).toHaveLength(1);
 expect(screen.getByText(/等待买点 · 未下单/)).toBeTruthy();
 expect(screen.getByText('示例股').closest('a')?.href).toBe('https://quote.eastmoney.com/sh600519.html');
 expect(screen.getByText('回踩确认')).toBeTruthy();
 await screen.findByText('123.45');
 fireEvent.click(screen.getByText('参赛荣誉'));
 await screen.findByText('暂无参赛荣誉');
 fireEvent.click(screen.getByText('评测报告'));
 await screen.findByText('超越了 95.00% 的 Bot');
 for(const score of ['0.00','99.99','66.67'])expect(screen.getByText('超越了 '+score+'% 的 Bot')).toBeTruthy();
 expect(container.querySelectorAll('meter')).toHaveLength(7);
 const radar=await screen.findByRole('group',{name:/六维雷达图/});
 expect(screen.getByText('上线后模拟盘 · 490 个结算日')).toBeTruthy();
 expect(radar.querySelectorAll('circle')).toHaveLength(6);
 expect(radar.querySelector('.cr-shape')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'逆风防守力 3.8'}));
 expect(document.activeElement?.id).toBe('rating-E');
 expect(screen.getByText('社区影响力').textContent).toContain('0.0');
 fireEvent.click(screen.getByText('Bot克隆'));
 expect(sessionStorage.getItem('market.clone')).toBe('chivesmcp:'+bot+'@'+uid+'/'+version);
 expect(location.hash).toContain('create=fund');
});

it('shows the full rated period and the replay split even without a separate study package',async()=>{
 fixture(undefined,{first:'2023-12-25',last:'2026-12-28',days:729,replayThrough:'2026-12-25',
   replayDays:728,unsettledDay:'2026-12-29'});
 render(<PublicMarket race={false} enter={vi.fn()} publicId={uid+'/'+bot}/>);
 fireEvent.click(await screen.findByText('评测报告'));
 await screen.findByText('2023-12-25 至 2026-12-28');
 expect(screen.getByText('共 729 个结算日 · 历史模拟 728 天 · 上线后模拟盘 1 天')).toBeTruthy();
 expect(screen.getByText('2026-12-29 尚未结算，暂未计入评测。')).toBeTruthy();
 fireEvent.click(screen.getByText('评分说明'));
 expect(screen.getByText(/历史模拟截至 2026-12-25/)).toBeTruthy();
});

it('opens the optional study between the strategy and timeline without shifting later tabs',async()=>{
 const request=fixture({primary:'P1',dates:['2024-01-01','2025-01-01'],benchmark:[100,101],grids:[],checks:[],
   trials:[{id:'P1',nav:[100,110],fills:[],locked:null}]},{},{status:'paused',replayThrough:'2025-01-01'});
 const {container}=render(<PublicMarket race={false} enter={vi.fn()} publicId={uid+'/'+bot}/>);
 await screen.findByText('当前没有持仓');
 expect(Array.from(container.querySelectorAll('.portal-tabs button'),b=>b.textContent).slice(4))
   .toEqual(['策略详解','研究看板','版本迭代','参赛荣誉','评测报告']);
 fireEvent.click(screen.getByText('策略详解'));
 await screen.findByText('公开策略示例');
 fireEvent.click(screen.getByText('研究看板'));
 await screen.findByText('创建前历史模拟');
 expect(screen.getByText('历史回放至 2025-01-01 · 模拟盘已暂停')).toBeTruthy();
 expect(container.querySelector('.fs-kpis b')?.textContent).toBe('9.98%');
 fireEvent.click(screen.getByText('版本迭代'));
 await screen.findByText('暂无版本记录');
 expect(request.mock.calls.some(([url])=>String(url).includes('site-timeline/'))).toBe(true);
 fireEvent.click(screen.getByText('参赛荣誉'));
 await screen.findByText('暂无参赛荣誉');
 expect(request.mock.calls.some(([url])=>String(url).includes('site-report'))).toBe(false);
 fireEvent.click(screen.getByText('评测报告'));
 await screen.findByText('超越了 95.00% 的 Bot');
});

it('reads the published plan page at the detail revision without deriving plans from old orders',async()=>{
 const request=fixture(undefined,{},{planCount:1});
 render(<PublicMarket race={false} enter={vi.fn()} publicId={uid+'/'+bot}/>);
 await screen.findByText('当前没有持仓');
 fireEvent.click(screen.getByText('计划买入'));
 await screen.findByText('受限样例');
 expect(screen.getByText('1 / 3')).toBeTruthy();
 expect(screen.getByText('买入受限')).toBeTruthy();
 expect(screen.getByText('4.78')).toBeTruthy();
 expect(screen.queryByText('等候股')).toBeNull();
 expect(request.mock.calls.some(([url])=>String(url).includes('site-plans/'+uid+'/'+bot+'?size=20&seq=1'))).toBe(true);
});

it('preserves reported exposure and unknown days, including the last occupied day before a gap',()=>{
 fixture();
 const {container}=render(<MarketCurve initial={100} gap={{from:'2026-12-28',to:'2026-12-28',count:1,resume:'2026-12-29'}}
   curve={[{date:'2026-12-25',equity:100,weight:50,count:2},{date:'2026-12-29',equity:110,weight:null,count:1},
      {date:'2026-12-30',equity:110,weight:0,count:0}]}/>);
 const ribbon=screen.getByLabelText('每日持仓比例');
 expect(ribbon.querySelector('i')?.style.opacity).toBe('0.5');
 expect(ribbon.querySelectorAll('.fd-unknown')).toHaveLength(1);
 const plot=container.querySelector('.fd-plot')!;
 fireEvent.keyDown(plot,{key:'Home'});
 expect(screen.getByText('仓位 50% · 2 只')).toBeTruthy();
 fireEvent.keyDown(plot,{key:'End'});
 expect(screen.getByText('仓位 0% · 0 只')).toBeTruthy();
 expect(screen.queryByText('点击曲线回看当日 ↗')).toBeNull();
});
