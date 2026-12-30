import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {BotStudio} from '../src/components/BotStudio';
import {jsonResponse} from './testUtils';

const blank={id:'',name:'',introduction:'',portrait:''};
const key='chives.workshop.current';
const session={id:'test',revision:1,mode:'new',stage:0,stages:[0],status:'了解需求',goals:{years:3,drawdown:15,ratio:60,returnPct:null},
  manual:blank,profile:blank,model:'codex / test · xhigh',messages:[{role:'advisor',text:'讲讲你的想法'}],versions:[],pending:['entry']};
afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear();location.hash='';});
it('starts blank with no authorization, persists a new meeting, and restarts explicitly',async()=>{
 const fetch=vi.fn(async (_url,init)=>jsonResponse(JSON.parse(init.body).action==='cancel'?{cancelled:true}:session));
 vi.stubGlobal('fetch',fetch);vi.stubGlobal('confirm',()=>true);
 render(<BotStudio data={{questions:{entry:'买点？'},portraits:[]}}/>);
 expect(screen.queryByRole('textbox',{name:'给总顾问发消息'})).toBeNull();
 expect((screen.getByText('同意创建') as HTMLButtonElement).disabled).toBe(true);
 expect(screen.queryByText('取消创建')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'全新创建'}));
 expect(await screen.findByText('讲讲你的想法')).toBeTruthy();
 expect(sessionStorage.getItem(key)).toBe('test');
 fireEvent.click(screen.getByText('重新开始'));
 await waitFor(()=>expect(sessionStorage.getItem(key)).toBeNull());
 expect(fetch.mock.calls.map(([,init])=>JSON.parse(init.body).action)).toEqual(['start','cancel']);
});
it.each(['any','all'])('only authorizes the accepted version with %s matching and locks while delivering',async match=>{
 sessionStorage.setItem(key,'test');
 const sent:unknown[]=[];
 const version={key:'P1',group:1,round:1,total:104,annual:24,dd:16,score:16,base:'P0',gain:4,overall:4,warning:true,
   target:120,reference:200,gaps:['回撤高出 1 个百分点'],label:'试验版'};
 const base={...session,group:1,round:1,stages:[0,1,2,3],stage:3,ended:true,pending:[],
    proposal:{digest:'proposal',package:{strategy:{title:'试验'},guide:'规则',cards:{layout:[]}}},
    versions:[version],research:[],messages:[{role:'advisor',text:'第 1 轮 · P1'}]};
 const auth={digest:'digest',receipt:'receipt'};
 vi.stubGlobal('fetch',vi.fn(async(_url,init)=>{
   const request=JSON.parse(init.body);sent.push(request);
   return jsonResponse({...base,selected:request.action==='read'?undefined:'P1',verified:request.action==='read'?undefined:version,revision:sent.length,
     ...(request.action==='accept'?{authorization:auth,accepted:'P1',board:[],workbench:{schema:1,research:{watch:'观察经营改善的企业。'},
       plans:{match,scope:match==='all'?'三项全部满足。':'出现任一入场条件。',signals:match==='all'?['估值','回落','涨跌幅']:['放量']},sell:{match:'any',scope:'持有时检查。',signals:['止损']},
       evidence:['来源和时点','判断'],update:'每日更新。'},
       profile:{...blank,introduction:'我调研盈利改善的企业。'},duties:'## 经营目标\n\n等待经营改善。',persona:'## 价值取向\n\n不追逐单季高增长。',publishedGuide:'## 买入时机与策略\n\n等待量价确认。'}:{}),
     ...(request.action==='confirm'?{stage:5,busy:true,committing:true}:{})});
 }));
 render(<BotStudio data={{portraits:[],questions:{}}}/>);
 expect(await screen.findByText(/提升不足 5/)).toBeTruthy();
 fireEvent.click(screen.getByText('用这版'));
 const accept=await screen.findByText('接受 P1 的未达标项');
 expect(screen.getByText('P1 · 定稿独立回放')).toBeTruthy();
 expect((screen.getByText('同意创建') as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(accept);
 await waitFor(()=>expect((screen.getByText('同意创建') as HTMLButtonElement).disabled).toBe(false));
 expect(screen.getByText('我调研盈利改善的企业。')).toBeTruthy();
 fireEvent.click(screen.getByText('预览工作台选股与依据'));
 expect(screen.getByText(match==='all'?/三项全部满足。信号包括估值、回落、涨跌幅/:/出现任一入场条件。信号包括放量/)).toBeTruthy();
 fireEvent.click(screen.getByText('预览将公开的策略详解与图表'));
 expect(screen.getByText('等待量价确认。')).toBeTruthy();
 fireEvent.click(screen.getByText('预览职责与人格'));
 expect(screen.getByText('等待经营改善。')).toBeTruthy();
 expect(screen.getByText('不追逐单季高增长。')).toBeTruthy();
 fireEvent.click(screen.getByText('同意创建'));
 await screen.findByText('Bot正在创建及验收测试中');
 expect(sent.at(-1)).toMatchObject({...auth,action:'confirm',revision:3});
 expect((screen.getByText('重新开始') as HTMLButtonElement).disabled).toBe(true);
});

it('separates validation actions and attachment uploads from the consent to create',async()=>{
 const calls:Record<string,unknown>[]=[];
 const profile={...session,mode:'validate'};
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
   if(String(url).endsWith('/uploads'))return jsonResponse({name:'signal.md',size:30,path:'uploads/signal.md',kind:'document'});
   const input=JSON.parse(init.body);calls.push(input);
   if(input.action==='start')return jsonResponse(profile);
   if(input.action==='chat')return jsonResponse({...profile,hasBrief:true,report:{id:'r'},stage:3,ended:true});
   if(input.action==='report')return jsonResponse({info:{id:'r'},path:'report.html',html:'<h1>验证完成</h1>'});
   if(input.action==='fork')return jsonResponse({...session,mode:'material',id:'branch',stage:3,hasBrief:true,parentReport:'r'});
   throw Error('unexpected action');
 }));
 render(<BotStudio data={{portraits:[],questions:{}}}/>);
 expect(screen.getByRole('button',{name:'基于文案/视频创建Bot'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'验证文案/视频策略'}));
 await screen.findByText('讲讲你的想法');
 for(const name of ['结束测试','创建Bot','同意创建'])expect((screen.getByRole('button',{name}) as HTMLButtonElement).disabled).toBe(true);
 expect(screen.queryByText('Bot 资料')).toBeNull();
 fireEvent.change(document.querySelector('.composer__file-input')!,{target:{files:[new File(['信号'],'signal.md')]}});
 await screen.findByText('signal.md');
 fireEvent.click(screen.getByRole('button',{name:'发送'}));
 await screen.findByTitle('三年历史模拟研究看板');
 expect(calls.find(a=>a.action==='chat')?.attachments).toEqual([{path:'uploads/signal.md'}]);
 expect((screen.getByRole('button',{name:'同意创建'}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getAllByRole('button',{name:'创建Bot'})[0]!);
 await screen.findByText('Bot 资料');
 expect(sessionStorage.getItem(key)).toBe('branch');
 expect(calls.some(a=>a.action==='confirm')).toBe(false);
});
it('separates a research capability gap from a request failure and keeps approval unavailable',async()=>{
 sessionStorage.setItem(key,'test');
 const fetch=vi.fn(async()=>jsonResponse({...session,mode:'material',hasBrief:true,
   goals:{...session.goals,blocked:'上版缺少盘中事件'},capability:{canDraft:true,compiled:false,ready:false,available:3,
     days:728,from:'2023-12-25',through:'2026-12-25',latest:'2026-12-29',firstGap:'2024-01-02',
     checks:[['盘中均价','可计算']],example:{sizing:'单票上限 20%'}}}));
 vi.stubGlobal('fetch',fetch);
 render(<BotStudio data={{questions:{entry:'买点？'},portraits:[]}}/>);
 expect(await screen.findByText('盘中规则检查')).toBeTruthy();
 expect(screen.queryByRole('alert')).toBeNull();
 expect(screen.getByText(/首个缺失交易日/)).toBeTruthy();
 expect((screen.getByText('同意创建') as HTMLButtonElement).disabled).toBe(true);
 expect(screen.getByText('按以上参数生成研究初稿')).toBeTruthy();
});
