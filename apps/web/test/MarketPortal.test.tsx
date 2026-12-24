import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PublicMarket} from '../src/components/PublicMarket';
import {jsonResponse} from './testUtils';

const uid='u_'+'1'.repeat(32),bot='sample_fund',version='a'.repeat(64);
const summary={uid,bot,version,seq:1,name:'风向标',model:'gpt-6.3-astra',provider:'Codex',nickname:'作者甲',
 initial:100,metrics:{annual:0.25,nav:1.2,daily:0,ytd:0,drawdown:0.1},month:0.05,quarter:.06,limits:3,clones:12,followers:9};
afterEach(()=>{cleanup();sessionStorage.clear();vi.unstubAllGlobals();location.hash='';});
function fixture(){
 const request=vi.fn(async(input:RequestInfo|URL)=>{
   const url=String(input);
   if(url.endsWith('/status'))return jsonResponse({uid});
   if(url.includes('site-page'))return jsonResponse({cursor:1,bots:[summary],next:null});
   if(url.includes('site-info'))return jsonResponse(summary);
   if(url.includes('site-report'))return jsonResponse({annual:{value:.25,total:10,wins:8}});
   if(url.includes('site-'))return jsonResponse({seq:1,items:[],next:null,total:0});
   return jsonResponse({summary,state:{positions:[],research:[],curve:[{date:'2026-01-01',equity:100}],journal:{orders:[{name:'示例股',side:'买入',budget:10}]}},versions:[{version}],package:{guide:'## 公开策略示例',strategy:{title:'趋势'}}});
 });
 vi.stubGlobal('fetch',request);
 return request;
}
it('keeps filter values across all boards and changes the score shown in each card',async()=>{
 const request=fixture();
 const {container}=render(<PublicMarket race={false} enter={vi.fn()}/>);
 await screen.findByText(/^风向标@/);
 fireEvent.change(screen.getByLabelText('全部模型'),{target:{value:'chatgpt'}});
 const grades=['25.00%','1.2000','5.00%','6.00%','3个','10.00%','12次','9次'];
 const tabs=container.querySelectorAll('.portal-tabs button');
 expect(tabs.length).toBe(8);
 for(const [i,t] of Array.from(tabs).entries()){
   fireEvent.click(t);
   await waitFor(()=>expect(container.querySelector('.portal-grade b')?.textContent).toBe(grades[i]));
   expect(String(request.mock.lastCall?.[0])).toContain('limit=100');
   expect(String(request.mock.lastCall?.[0])).toContain('family=chatgpt');
 }
 fireEvent.click(screen.getByRole('button',{name:'我的'}));
 await waitFor(()=>expect(String(request.mock.lastCall?.[0])).toContain('author='+uid));
 expect(String(request.mock.lastCall?.[0])).toContain('limit=20');
 fireEvent.click(screen.getByText('我的关注'));
 await waitFor(()=>expect(String(request.mock.lastCall?.[0])).toContain('following=1'));
});
it('loads details on demand, shows percentile bars and carries the exact version into creation',async()=>{
 const request=fixture();
 const {container}=render(<PublicMarket race={false} enter={vi.fn()} publicId={uid+'/'+bot}/>);
 await screen.findByText('当前没有持仓');
 expect(request.mock.calls.some(([url])=>String(url).includes('site-report'))).toBe(false);
 fireEvent.click(screen.getByText('计划买入'));
 expect(screen.getByText(/示例股/)).toBeTruthy();
 fireEvent.click(screen.getByText('参赛荣誉'));
 await screen.findByText('暂无参赛荣誉');
 fireEvent.click(screen.getByText('评测报告'));
 await screen.findByText('击败 80.0% 的 Bot');
 expect(container.querySelectorAll('meter')).toHaveLength(7);
 fireEvent.click(screen.getByText('Bot克隆'));
 expect(sessionStorage.getItem('market.clone')).toBe('chivesmcp:'+bot+'@'+uid+'/'+version);
 expect(location.hash).toContain('create=fund');
});
