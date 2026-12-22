// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {Hotspots} from '../src/components/Hotspots';

afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();});
it('opening the empty board is read-only and refresh stays busy after the POST until the job finishes',async()=>{
 vi.useFakeTimers();
 const board={title:'资金流入榜',note:'本地规则',columns:['净流入占市值','五日涨跌'],rows:[],asOf:'',url:''};
 let state='idle';
 const api=vi.fn(async(_url:string,opts:RequestInit)=>{
   if(opts.method==='POST')state='running';
   return Response.json({mode:'local',status:{state},snapshot:{boards:{in:board},retained:[],publishedAt:''}});
 });
 vi.stubGlobal('fetch',api);
 await act(async()=>{render(<Hotspots onAskExpert={()=>{}}/>);});
 expect(screen.getByText('尚无本地数据')).toBeTruthy();
 expect((screen.getByRole('button',{name:'问AI'}) as HTMLButtonElement).disabled).toBe(true);
 expect(api.mock.calls.every(([,o])=>o.method!=='POST')).toBe(true);
 await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'刷新榜单'}));});
 const working=screen.getByRole('button',{name:'榜单刷新中'}) as HTMLButtonElement;
 expect(working.disabled).toBe(true);expect(working.className).toBe('hs-refreshing');
 fireEvent.click(working);expect(api.mock.calls.filter(([,o])=>o.method==='POST')).toHaveLength(1);
 state='ready';await act(async()=>{await vi.advanceTimersByTimeAsync(3100);});
 expect((screen.getByRole('button',{name:'刷新榜单'}) as HTMLButtonElement).disabled).toBe(false);
});
it('displays only the five-session price return, including the ETF board, and attaches the same value',async()=>{
 const row={code:'TEST',name:'样本 ETF',metric:'10.0',r5:-1.23,r30:12.34,shareChange:9.87};
 const board={title:'全球热门板块榜',publishedAt:'2026-12-04T16:01:02+08:00',note:'仅测试',url:'',asOf:'2026-12-04',columns:['热度指数','五日涨跌'],rows:[row]};
 vi.stubGlobal('fetch',async()=>Response.json({status:{state:'ready'},snapshot:{boards:{global:board},retained:['global'],publishedAt:'2026-12-07'}}));
 const ask=vi.fn();await act(async()=>{render(<Hotspots onAskExpert={ask}/>);});
 expect(screen.getByRole('columnheader',{name:'五日涨跌'})).toBeTruthy();
 expect(screen.getByText('-1.23%')).toBeTruthy();expect(screen.queryByText('+9.87%')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'问AI'}));
 const file=ask.mock.calls[0]![1] as File;
 const md=await new Promise<string>(resolve=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.readAsText(file);});
 expect(screen.getByText(/数据日期：2026-12-04 · 沿用上期/)).toBeTruthy();
 expect(md).toContain('本地采集：2026-12-04T16:01:02+08:00 · 沿用上期');expect(md).not.toContain('2026-12-07');
 expect(md).toContain('五日涨跌');expect(md).toContain('-1.23%');expect(md).not.toContain('9.87%');
});
