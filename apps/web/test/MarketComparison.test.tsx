import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {MarketComparison,PublicMarket} from '../src/components/PublicMarket';
import {jsonResponse} from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});

it('compares both Bots over their shared settlement dates',async()=>{
 const uid='u_'+'1'.repeat(32);
 const bots=[{uid,bot:'one_fund',name:'甲基金'},{uid,bot:'two_fund',name:'乙基金'}];
 const mock=vi.fn(async(input:RequestInfo|URL)=>{
   const first=String(input).includes('one_fund');
   const curve=first
     ?[{date:'2026-12-01',equity:50},{date:'2026-12-02',equity:100},{date:'2026-12-03',equity:110}]
     :[{date:'2026-12-02',equity:200},{date:'2026-12-03',equity:190},{date:'2026-12-04',equity:400}];
   return jsonResponse({summary:bots[first?0:1],state:{curve}});
 });
 vi.stubGlobal('fetch',mock);
 vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
 const askAdvisor=vi.fn();
 render(<MarketComparison bots={bots} remove={()=>{}} askAdvisor={askAdvisor}/>);
 expect(mock).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'比较两只 Bot'}));
 expect(await screen.findByText('+10.00%')).toBeTruthy();
 expect(screen.getByText('-5.00%')).toBeTruthy();
 expect(screen.getByText(/2026-12-02 至 2026-12-03/)).toBeTruthy();
 expect(mock).toHaveBeenCalledTimes(2);
 expect(screen.getByRole('img',{name:'共同结算日归一化累计收益曲线'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'请总顾问分析'}));
 expect(askAdvisor).toHaveBeenCalledWith(expect.stringContaining('2026-12-02 至 2026-12-03'));
 expect(askAdvisor).toHaveBeenCalledWith(expect.stringContaining('乙基金'));
 expect(mock).toHaveBeenCalledTimes(2);
});

it('returns from a market Bot to the original holding page and scroll position',async()=>{
 const uid='u_'+'1'.repeat(32);
 const bot={uid,bot:'one_fund',name:'甲基金',model:'Codex'};
 const second={...bot,bot:'two_fund',name:'乙基金'};
 const holdingHash='#/bots/market/holding%2F001208.SZ';
 const originalHash=location.hash;
 location.hash=holdingHash;
 try{
   const fetchPage=vi.fn(async(input:RequestInfo|URL)=>{
     const path=String(input);
     if(!path.includes('site-page'))return jsonResponse({error:{message:'暂无详情'}},404);
     const next=path.includes('before=2');
     return jsonResponse({cursor:2,bots:[next?second:bot],next:next?null:2});
   });
   vi.stubGlobal('fetch',fetchPage);
   const props={race:false,enter:()=>{}};
   const view=render(<PublicMarket {...props} holdingCode="001208.SZ"/>);
   await screen.findByRole('button',{name:/甲基金@/});
   fireEvent.click(screen.getByRole('button',{name:'下一页'}));
   const card=await screen.findByRole('button',{name:/乙基金@/});
   const pane=card.closest('section')!;
   pane.scrollTop=440;
   fireEvent.click(card);
   view.rerender(<PublicMarket {...props} publicId={uid+'/'+second.bot}/>);
   expect(pane.scrollTop).toBe(0);
   fireEvent.click(await screen.findByRole('button',{name:/返回市场/}));
   expect(location.hash).toBe(holdingHash);
   view.rerender(<PublicMarket {...props} holdingCode="001208.SZ"/>);
   expect(pane.scrollTop).toBe(440);
   await waitFor(()=>expect(fetchPage.mock.lastCall?.[0]).toEqual(expect.stringContaining('before=2&revision=2')));
   expect(screen.getByText('第 2 页')).toBeTruthy();
   expect(screen.getByRole('button',{name:/乙基金@/})).toBeTruthy();
 }finally{
   location.hash=originalHash;
 }
});

it('opens a strategy share as a versioned market route',async()=>{
 const uid='u_'+'1'.repeat(32);
 const version='a'.repeat(64);
 const originalHash=location.hash;
 location.hash='#/bots/market';
 try{
   const fetchPage=vi.fn(async(input:RequestInfo|URL)=>String(input).includes('site-page')
     ?jsonResponse({cursor:1,bots:[],next:null})
     :jsonResponse({error:{message:'暂无详情'}},404));
   vi.stubGlobal('fetch',fetchPage);
   const props={race:false,enter:()=>{}};
   const view=render(<PublicMarket {...props}/>);
   fireEvent.change(screen.getByRole('searchbox',{name:'搜索 Bot'}),{
     target:{value:'chivesmcp:one_fund@'+uid+'/'+version}
   });
   fireEvent.click(screen.getByRole('button',{name:'打开分享策略'}));
   expect(decodeURIComponent(location.hash)).toBe('#/bots/market/'+uid+'/one_fund/'+version);
   view.rerender(<PublicMarket {...props} publicId={uid+'/one_fund'} publicVersion={version}/>);
   await waitFor(()=>expect(fetchPage.mock.lastCall?.[0]).toEqual(expect.stringContaining('/one_fund/'+version+'?')));
 }finally{
   location.hash=originalHash;
 }
});
