import {act,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PublicMarket,TradeHistory} from '../src/components/PublicMarket';

vi.mock('../src/components/FundBotInstall',()=>({FundBotInstall:()=>null}));
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

// The full-ledger UI remains available through the competition route. Portal pages fetch sections independently.
async function fixture(compact=false,skip=false){
  let seq=1,offline=false;
  const row=()=>({uid:'u_12345',bot:'example',cursor:seq,name:'测试选手',version:'v'+seq,seq,model:'fixture',initial:100,cash:50,equity:100,holdings:1,fills:1});
  vi.stubGlobal('fetch',async(url:string)=>{
    if(compact&&url.endsWith('&known='+seq))return {ok:true,json:async()=>({unchanged:seq,offline,cachedAt:'2025-04-01T00:00:00Z'})};
    const before=Number(new URL(url,'http://localhost').searchParams.get('before'));
    const report=before?before-(skip?2:1):seq;
    const value=url.endsWith('status')?{uid:'viewer'}:url.endsWith('/rankings')?{bots:[row()]}:
      url.includes('/history')?{items:[{seq:report,positions:[],research:[{code:'TEST',name:'调研'+report}],trades:[],version:'v'+report,cash:50,equity:100}],next:report>1?report:null,offline}:
      {summary:row(),versions:[{seq,version:'v'+seq}],offline,package:{guide:'策略'+seq,strategy:{title:'版本'+seq}},
       state:{positions:[{name:'样例',code:'TEST',shares:seq*100,cost:1,close:1}],curve:[],trades:[],research:[]}};
    return {ok:true,json:async()=>value};
  });
  render(<PublicMarket race enter={()=>{}}/>);
  const card=await screen.findByText(/^测试选手@/);
  vi.useFakeTimers();
  await act(async()=>{fireEvent.click(card);});
  expect(screen.getByText('版本1')).toBeTruthy();
  return async(n:number,cached=false)=>{
    seq=n;offline=cached;
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
  };
}
it('updates the visible ledger but pins an open clone and rejects an older offline response',async()=>{
  const advance=await fixture();
  fireEvent.click(screen.getByText('持仓与调研'));
  fireEvent.click(screen.getByText('克隆此策略'));
  const input=screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.change(input,{target:{value:'新名字'}});
  await advance(2);
  expect(screen.getByText(/200 股/)).toBeTruthy();
  expect(input.value).toBe('新名字');
  expect(screen.getByText(/固定为 v1/)).toBeTruthy();
  const notice=screen.getByText(/将克隆选定版本/);
  expect(notice.querySelectorAll('strong')[0]?.title).toBe('v1');
  expect(notice.querySelectorAll('strong')[1]?.title).toBe('v2');
  await advance(1,true);
  expect(screen.getByText(/保留当前数据/)).toBeTruthy();
  expect(screen.getByText(/200 股/)).toBeTruthy();
  await advance(3);
  expect(screen.getByText(/300 股/)).toBeTruthy();
  expect(notice.querySelectorAll('strong')[0]?.title).toBe('v1');
  expect(notice.querySelectorAll('strong')[1]?.title).toBe('v3');
  expect(screen.queryByText(/保留当前数据/)).toBeNull();
  fireEvent.click(screen.getByText('取消'));
  fireEvent.click(screen.getByText('经营概况'));
  expect(screen.getByText('版本1')).toBeTruthy();
});
it('keeps expanded history entries through a new upload and reconnects after offline cache',async()=>{
  const advance=await fixture();
  await act(async()=>{fireEvent.click(screen.getByText('上报记录'));});
  const first=screen.getByText(/第 1 次/);
  fireEvent.click(first);
  await advance(1,true);
  expect(screen.getByText(/当前显示本机缓存/)).toBeTruthy();
  await advance(2);
  expect(screen.queryByText(/当前显示本机缓存/)).toBeNull();
  expect(screen.getByText(/第 2 次/)).toBeTruthy();
  expect(screen.getByText(/第 1 次/).closest('details')?.open).toBe(true);
});

it('bounds long trade histories, freezes older pages on updates and filters the whole ledger',()=>{
 const trades=Array.from({length:30000},(_,i)=>({code:i?'X.SH':'OLD.SZ',name:i?'常规':'最早记录',
   date:i?'2025-04-03':'2024-03-01',at:'09:35',shares:i+1,price:10,cost:1,side:i%2?'卖出':'买入'}));
 const {container,rerender}=render(<TradeHistory trades={trades}/>);
 const lines=()=>container.querySelectorAll('.pm-trades p');
 expect(lines()).toHaveLength(30);
 expect(lines()[0]?.textContent).toContain('30000 股');
 fireEvent.click(screen.getByText('下一页'));
 rerender(<TradeHistory trades={[...trades,{...trades[0]!,shares:30001}]}/>);
 expect(lines()[0]?.textContent).toContain('29970 股');
 fireEvent.click(screen.getByText('新增 1 笔，回到最新'));
 expect(lines()[0]?.textContent).toContain('30001 股');
 fireEvent.click(screen.getByText('最早'));
 expect(lines()).toHaveLength(1);
 for(const value of ['old.sz','最早记录','2024-03']){
   fireEvent.change(screen.getByLabelText('搜索成交'),{target:{value}});
   expect(lines()).toHaveLength(2);
 }
 fireEvent.change(screen.getByLabelText('成交方向'),{target:{value:'卖出'}});
 expect(screen.getByText('没有符合条件的模拟成交。')).toBeTruthy();
});

it('keeps visible details through lightweight offline refresh and follows the next event',async()=>{
  const advance=await fixture(true);
  fireEvent.click(screen.getByText('持仓与调研'));
  await advance(1,true);
  expect(screen.getByText(/当前显示本机缓存/)).toBeTruthy();
  expect(screen.getByText(/100 股/)).toBeTruthy();
  await advance(1);
  expect(screen.queryByText(/当前显示本机缓存/)).toBeNull();
  await advance(2);
  expect(screen.getByText(/200 股/)).toBeTruthy();
});

it('validates browser increments before merging and keeps the selected trade page',async()=>{
  const row={uid:'u_12345',bot:'sample',name:'增量选手',version:'v1',seq:1,cursor:1,model:'fixture',
    initial:100,cash:50,equity:100,holdings:0,fills:31};
  const trades=Array.from({length:32},(_,i)=>({code:'X.SH',name:'模拟',date:'2025-04-03',at:'09:35',
    shares:i+1,price:10,cost:1,side:'买入'}));
  const state={positions:[],research:[],curve:[],trades:trades.slice(0,31)};
  let invalid=true;
  const seen:string[]=[];
  vi.stubGlobal('fetch',async(url:string)=>{
    const value=url.endsWith('status')?{uid:'viewer'}:url.endsWith('/rankings')?{bots:[row]}:
      url.includes('known=')?{appendTo:1,summary:{...row,seq:2,cursor:2,fills:invalid?33:32},
        versions:[],state:{...state,trades:trades.slice(31)}}:
        {summary:row,versions:[],package:{guide:'策略',strategy:{title:'策略原文'}},state};
    seen.push(url);
    return {ok:true,json:async()=>value};
  });
  render(<PublicMarket race enter={()=>{}}/>);
  fireEvent.click(await screen.findByText(/^增量选手@/));
  fireEvent.click(await screen.findByText('历史成交'));
  fireEvent.click(screen.getByText('下一页'));
  const refresh=async()=>act(async()=>{fireEvent.click(screen.getByText('刷新'));});
  await refresh();
  expect(screen.getByText(/暂时无法更新/)).toBeTruthy();
  expect(seen.at(-1)).toContain('known=1&fills=31&version=v1');
  invalid=false;
  await refresh();
  expect(screen.getByText(/1 股 ×/)).toBeTruthy();
  fireEvent.click(screen.getByText('新增 1 笔，回到最新'));
  expect(screen.getByText(/32 股 ×/)).toBeTruthy();
  fireEvent.click(screen.getByText('经营概况'));
  expect(screen.getByText('策略原文')).toBeTruthy();
});

it('keeps expanded reports across a burst and fills each missing range without duplicate rows',async()=>{
 const advance=await fixture();
 await act(async()=>{fireEvent.click(screen.getByText('上报记录'));});
 const first=screen.getByText(/第 1 次/).closest('details')!;
 first.open=true;
 await advance(4);
 expect(first.isConnected&&first.open).toBe(true);
 await act(async()=>{fireEvent.click(screen.getByText(/补读中间 2 次/));});
 await advance(6);
 expect(screen.getAllByText(/补读中间 1 次/)).toHaveLength(2);
 for(let i=0;i<2;i++)await act(async()=>{fireEvent.click(screen.getAllByText(/补读中间 1 次/)[0]!);});
 expect(screen.queryByText(/补读中间/)).toBeNull();
 expect(screen.getAllByText(/第 [1-6] 次/).map(el=>el.textContent?.slice(0,5)))
   .toEqual([6,5,4,3,2,1].map(n=>'第 '+n+' 次'));
 expect(first.isConnected&&first.open).toBe(true);
 expect(screen.getByText(/调研3/)).toBeTruthy();
 expect(screen.queryByText('继续读取')).toBeNull();
});

it('rejects a skipped upload in a continuation instead of hiding the gap',async()=>{
 const advance=await fixture(false,true);
 await act(async()=>{fireEvent.click(screen.getByText('上报记录'));});
 await advance(5);
 await act(async()=>{fireEvent.click(screen.getByText(/补读中间 3 次/));});
 expect(screen.getByText(/上报记录序号不连续/)).toBeTruthy();
 expect(screen.getByText(/补读中间 3 次/)).toBeTruthy();
 expect(screen.queryByText(/第 3 次/)).toBeNull();
 expect(screen.getByText(/第 1 次/)).toBeTruthy();
});

it('opens only the shared revision with no implicit clone or external URL',async()=>{
 const uid='u_'+'a'.repeat(32),version='b'.repeat(64),latest='c'.repeat(64);
 const code='chivesmcp:demo@'+uid+'/'+version;
 const calls:string[]=[];
 const writeText=vi.fn().mockResolvedValue(undefined);
 vi.stubGlobal('navigator',{clipboard:{writeText}});
 vi.stubGlobal('fetch',async(url:string,options:RequestInit)=>{
   expect(options.method).toBeUndefined();
   calls.push(url);
   if(url.includes('site-positions'))return {ok:true,json:async()=>({items:[],next:null,total:0,seq:2})};
   const value=url.endsWith('status')?{uid:'viewer'}:url.includes('site-page')?{bots:[],cursor:1}:
     {summary:{uid,bot:'demo',name:'样本',model:'fixture',version:latest,seq:2},versions:[{seq:1,version},{seq:2,version:latest}],
      package:{guide:'历史策略',strategy:{}},state:{curve:[],positions:[],trades:[],research:[]}};
   return {ok:true,json:async()=>value};
 });
 const view=render(<PublicMarket race={false} enter={vi.fn()}/>);
 const input=screen.getByRole('searchbox');
 fireEvent.change(input,{target:{value:code+'/../history'}});
 expect((screen.getByText('打开分享策略') as HTMLButtonElement).disabled).toBe(true);
 fireEvent.change(input,{target:{value:code}});
 fireEvent.click(screen.getByText('打开分享策略'));
 await vi.waitFor(()=>expect(decodeURIComponent(location.hash)).toContain(uid+'/demo/'+version));
 view.rerender(<PublicMarket race={false} enter={vi.fn()} publicId={uid+'/demo'} publicVersion={version}/>);
 fireEvent.click(await screen.findByText('策略详解'));
 expect(await screen.findByText('历史策略')).toBeTruthy();
 expect(screen.getByText(/正在查看分享的历史策略/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'策略分享'}));
 expect(writeText).toHaveBeenCalledWith(code);
 expect(calls.filter(u=>u.includes('/bots/'))).toEqual(['/api/chivesmcp/market/bots/'+uid+'/demo/'+version+'?refresh=1&compact=2']);
 expect(calls.some(u=>u.includes('clone'))).toBe(false);
});

it.each([{uid:'u_other'},{bot:'other'}])('rejects a full refresh from another market identity %o',async mismatch=>{
  const advance=await fixture();
  fireEvent.click(screen.getByText('持仓与调研'));
  const original=globalThis.fetch;
  vi.stubGlobal('fetch',async(url:string)=>{
    const result=await (await original(url)).json();
    return {ok:true,json:async()=>({...result,summary:{...result.summary,...mismatch}})};
  });
  await advance(2);
  expect(screen.getByText(/100 股/)).toBeTruthy();
  expect(screen.queryByText(/200 股/)).toBeNull();
  expect(screen.getByText(/保留当前记录/)).toBeTruthy();
  vi.stubGlobal('fetch',original);
  await advance(3);
  expect(screen.getByText(/300 股/)).toBeTruthy();
});

it('ignores a late strategy failure after returning to the market',async()=>{
  await fixture();
  fireEvent.click(screen.getByText('策略与版本'));
  const original=globalThis.fetch;
  let fail!:(reason:Error)=>void;
  vi.stubGlobal('fetch',()=>new Promise((_,reject)=>{fail=reject;}));
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'v1'}});
  vi.stubGlobal('fetch',original);
  await act(async()=>{fireEvent.click(screen.getByText(/返回榜单/));});
  await act(async()=>{fail(Error('旧请求失败'));});
  expect(screen.queryByText('旧请求失败')).toBeNull();
  expect(screen.getByText(/^测试选手@/)).toBeTruthy();
});

it.each(['online','timer','button'])('retries a missing history page after a new head via %s',async mode=>{
 const advance=await fixture();
 await act(async()=>{fireEvent.click(screen.getByText('上报记录'));});
 const first=screen.getByText(/第 1 次/).closest('details')!;
 first.open=true;
 await advance(4);
 const fetchPage=globalThis.fetch;
 let blocked=true,attempts=0;
 vi.stubGlobal('fetch',async(url:string)=>{
   if(url.endsWith('/history?before=4')){
     attempts++;
     if(blocked)throw Error('连接中断');
   }
   return fetchPage(url);
 });
 await act(async()=>{fireEvent.click(screen.getByText(/补读中间 2 次/));});
 expect(screen.getByText(/连接中断/)).toBeTruthy();
 await advance(5);
 expect(screen.getByText(/第 5 次/)).toBeTruthy();
 expect(screen.getByText(/连接中断/)).toBeTruthy();
 const prior=attempts;
 blocked=false;
 await act(async()=>{
   if(mode==='online')window.dispatchEvent(new Event('online'));
   else if(mode==='button')fireEvent.click(screen.getByText(/重试第 3 次/));
   else await vi.advanceTimersByTimeAsync(10000);
 });
 expect(attempts).toBe(prior+1);
 expect(screen.getAllByText(/第 3 次/)).toHaveLength(1);
 expect(screen.queryByText(/连接中断/)).toBeNull();
 expect(first.isConnected&&first.open).toBe(true);
});

it.each([false,true])('keeps a newer list across a stale local restart (race=%s)',async race=>{
  let cursor=5;
  vi.stubGlobal('fetch',async(url:string)=>({ok:true,json:async()=>url.endsWith('status')?{uid:'viewer'}:{
    cursor,offline:cursor===4,bots:[{uid:'u_12345',bot:'example',cursor,name:'选手版本'+cursor,
      version:'v1',seq:cursor,model:'fixture',initial:100,cash:50,equity:100,holdings:1,fills:1}]}}));
  render(<PublicMarket race={race} enter={()=>{}}/>);
  await screen.findByText(/^选手版本5@/,{selector:'strong'});
  const refresh=()=>act(async()=>{fireEvent.click(screen.getByText('刷新'));});
  cursor=4;await refresh();
  expect(screen.queryByText(/^选手版本4@/,{selector:'strong'})).toBeNull();
  expect(screen.getByText(/^选手版本5@/,{selector:'strong'})).toBeTruthy();
  expect(screen.getByText(/较早的榜单/)).toBeTruthy();
  cursor=6;await refresh();
  expect(screen.getByText(/^选手版本6@/,{selector:'strong'})).toBeTruthy();
  expect(screen.queryByText(/较早的榜单/)).toBeNull();
});

it('never merges a continuation from another market snapshot',async()=>{
  const row=(cursor:number)=>({uid:'u_12345',bot:'b'+cursor,cursor,name:'公开作品'+cursor,model:'fixture',initial:100,equity:100});
  let mismatch=true;
  vi.stubGlobal('fetch',async(url:string)=>({ok:true,json:async()=>url.endsWith('status')?{uid:'viewer'}:
    url.includes('before=3')?{cursor:mismatch?4:3,bots:[row(mismatch?4:2)],next:null}:{cursor:3,bots:[row(3)],next:3}}));
  render(<PublicMarket race={false} enter={()=>{}}/>);
  await screen.findByText(/^公开作品3@/);
  await act(async()=>{fireEvent.click(screen.getByText('下一页'));});
  expect(screen.queryByText(/^公开作品4@/)).toBeNull();
  expect(screen.getByText(/分页版本不一致/)).toBeTruthy();
  mismatch=false;
  await act(async()=>{fireEvent.click(screen.getByText('下一页'));});
  expect(screen.getByText(/^公开作品2@/)).toBeTruthy();
  expect(screen.queryByText(/分页版本不一致/)).toBeNull();
});

it('preserves the current page during an interruption and resumes on reconnect',async()=>{
  const row=(cursor:number)=>({uid:'u_12345',bot:'b'+cursor,cursor,name:'断线作品'+cursor,model:'fixture',initial:100,equity:100});
  let mode='partial';
  vi.stubGlobal('fetch',async(url:string)=>({ok:true,json:async()=>{
    if(url.endsWith('status'))return {uid:'viewer'};
    if(mode==='old')return {cursor:2,bots:[row(2)],offline:true};
    if(url.includes('before=4')&&mode!=='retry')return {cursor:4,bots:[row(3)],next:3};
    if(url.includes('before=3')&&mode==='online')return {cursor:4,bots:[row(2)],next:null};
    if(url.includes('before='))throw Error('连接中断');
    return {cursor:4,bots:[row(4)],next:4};
  }}));
  render(<PublicMarket race={false} enter={()=>{}}/>);
  await screen.findByText(/^断线作品4@/);
  fireEvent.click(screen.getByText('下一页'));
  await screen.findByText(/^断线作品3@/);
  for(mode of ['old','retry','online']){
    await act(async()=>{window.dispatchEvent(new Event('online'));});
    expect(screen.queryByText(/^断线作品4@/)).toBeNull();
    expect(screen.getByText(/^断线作品3@/)).toBeTruthy();
  }
  fireEvent.click(screen.getByText('下一页'));
  await screen.findByText(/^断线作品2@/);
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([true,false])('keeps the clone receipt stable after a lost response and prevents edits during publication (storage=%s)',async storage=>{
  vi.stubGlobal('prompt',vi.fn(()=> '3'));
  if(!storage)vi.stubGlobal('sessionStorage',new Proxy({},{get(){throw Error('storage disabled');}}));
  else sessionStorage.clear();
  await fixture();
  fireEvent.click(screen.getByText('克隆此策略'));
  const input=screen.getByPlaceholderText('3～10 个汉字，同名时必填') as HTMLInputElement;
  const requests:{requestId:string,name:string,version:string}[]=[];
  let fail!:()=>void;
  const previous=globalThis.fetch;
  vi.stubGlobal('fetch',(url:string,init:RequestInit)=>{
    if(!url.endsWith('/clone'))return previous(url,init);
    requests.push(JSON.parse(String(init.body)));
    return new Promise((_,reject)=>{fail=()=>reject(Error('回执丢失'));});
  });
  const rename=(value:string)=>fireEvent.change(input,{target:{value}});
  for(const [key,value] of [['单票上限 %','10'],['总仓上限 %','60'],['最多持股数','6']])
    fireEvent.change(screen.getByLabelText(key!),{target:{value}});
  rename('复核者');
  for(const name of ['复核者','复核者','观察者']){
    rename(name);
    fireEvent.click(screen.getByText('克隆并公开'));
    expect(input.disabled).toBe(true);
    expect((screen.getByText('取消') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText(/返回榜单/) as HTMLButtonElement).disabled).toBe(true);
    await act(async()=>fail());
    expect(input.disabled).toBe(false);
    rename('临时名');
  }
  expect(requests).toHaveLength(3);
  expect(requests[0]).toMatchObject({execution:{maxSinglePct:10,maxTotalPct:60,maxPositions:6}});
  expect(requests[0].version).toBe('v1');
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2].requestId).not.toBe(requests[0].requestId);
  if(storage)sessionStorage.clear();
});

it('opens ranked touches with exchange timestamps and the holding before each print',async()=>{
 const dates=['01','02','03','07','08','09'].map(day=>'2025-04-'+day);
 const row={uid:'u_12345',bot:'sample',name:'触板选手',seq:4,version:'v4',hits:1,hitsRank:1,model:'fixture'};
 const print={date:dates[2],name:'样例',code:'TEST',at:'2025-04-03T02:00:00Z'};
 const state={hits:[print,{...print,date:dates[0],name:'基准日',at:'10:00:00'},
   {...print,at:'12:45:00'},{...print,at:'bad'},{...print,at:'09:30:00'}],
   trades:[{...print,side:'卖出',shares:100,at:'10:20:00'},
     {...print,side:'卖出',shares:200,at:'09:45:00'},
     {...print,side:'买入',shares:300,at:'2025-04-03T09:30:00+08:00'}]};
 vi.stubGlobal('fetch',async(url:string)=>({ok:true,json:async()=>url.endsWith('status')?{uid:'viewer'}:
   url.endsWith('rankings')?{bots:[row],dates,cursor:4}:{summary:row,state,versions:[],package:{strategy:{}}}}));
 render(<PublicMarket race enter={()=>{}}/>);
 fireEvent.click(await screen.findByText('持仓命中涨停数'));
 fireEvent.click(await screen.findByText(/^触板选手@/,{selector:'strong'}));
 expect(await screen.findByText(/榜单计入 1 只/)).toBeTruthy();
 expect(screen.getByText(/10:00:00.*此前持有 100 股/)).toBeTruthy();
 expect(screen.getByText(/10:20:00/)).toBeTruthy();
 expect(screen.getByText(/没有更早的有效持仓/)).toBeTruthy();
 expect(screen.getByText(/计分时段外/)).toBeTruthy();
 expect(screen.getByText(/时间待核/)).toBeTruthy();
 expect(screen.queryByText(/基准日/)).toBeNull();
});

it('replaces a short offline list when the same revision is recovered',async()=>{
  const row=(cursor:number)=>({uid:'u_12345',bot:'b'+cursor,cursor,name:'补回作品'+cursor,model:'fixture',initial:100,equity:100});
  let offline=true;
  vi.stubGlobal('fetch',async(url:string)=>({ok:true,json:async()=>url.endsWith('status')?{uid:'viewer'}:
    url.includes('before=3')?{cursor:3,total:2,bots:[row(2)],next:null}:
      {cursor:3,total:offline?1:2,bots:[row(3)],offline,next:offline?null:3}}));
  render(<PublicMarket race={false} enter={()=>{}}/>);
  await screen.findByText(/^补回作品3@/);
  offline=false;
  await act(async()=>{window.dispatchEvent(new Event('online'));});
  fireEvent.click(screen.getByText('下一页'));
  expect(await screen.findByText(/^补回作品2@/)).toBeTruthy();
  expect(screen.queryByText(/当前显示本机缓存/)).toBeNull();
});
