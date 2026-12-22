import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {HubPublications} from '../src/components/HubPublications';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const work={name:'测试员',slug:'test',private_version:'1.0.2',id:'bot',digest:'hash',requested_auto:null};
it('首次公开须主动确认，取消不发请求，送审后读回授权',async()=>{
 const sent:unknown[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({pending:true});}
  return Response.json({owner:'alice',mine:[{...work,requested_auto:sent.length?true:null}],reviews:[]});
 }));
 render(<HubPublications/>);
 fireEvent.click(await screen.findByText('仅送审此版'));
 fireEvent.click(screen.getByText('取消'));
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('送审并开启每周自动送审'));
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('确认操作'));
 await screen.findByText('审核中 · 已申请每周自动送审');
 expect(sent).toEqual([{botId:'bot',action:'submit',auto:true,digest:'hash'}]);
});
it('下架带当前发行号，审核员不能批准摘要不符的包',async()=>{
 const sent:unknown[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({withdrawn:true});}
  return Response.json({owner:'alice',mine:[{...work,version:'1.0.1',release_id:'published'}],
   reviews:[{slug:'other',handle:'test',bot_id:'item',valid:false}]});
 }));
 render(<HubPublications/>);
 fireEvent.click(await screen.findByText('下架全部版本'));
 expect(screen.queryByText('批准发行')).toBeNull();
 expect(screen.getByText(/已安装的副本及私有历史保留/)).toBeTruthy();
 fireEvent.click(screen.getByText('确认操作'));
 await waitFor(()=>expect(sent).toEqual([{botId:'bot',action:'unlist',releaseId:'published'}]));
});
it('模拟账本独立确认并按作品撤销，无本地账户时禁止启用',async()=>{
 const sent:unknown[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({});}
  return Response.json({owner:'alice',mine:[{...work,can_share:sent.length<2,ledger_public:sent.length===1,
   ledger_here:sent.length===1}],reviews:[]});
 }));
 const changed=vi.fn();
 render(<HubPublications onVisibilityChange={changed}/>);
 fireEvent.click(await screen.findByText('授权同步模拟账本'));
 expect(screen.getByText(/仅原账户能重新授权/)).toBeTruthy();
 expect(screen.getByText(/全部历史及后续结算/)).toBeTruthy();
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('确认操作'));
 fireEvent.click(await screen.findByText('撤销账本授权'));
 fireEvent.click(screen.getByText('确认操作'));
 await screen.findByText('模拟账本 · 未授权');
 expect(screen.queryByText('授权同步模拟账本')).toBeNull();
 expect(changed).toHaveBeenCalledTimes(2);
 expect(sent).toEqual([true,false].map(enabled=>({action:'ledger-consent',botId:'bot',slug:'test',enabled})));
});
it('无成交与未日结分别展示，本机考察状态独立于服务器核验',async()=>{
 const activity={day:'2026-12-16',received:true,sealed:true,verified:false,positions:0,fills:0};
 const first={...work,ledger_here:true,ledger_public:true,activity,localReview:{date:activity.day,complete:true}};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({owner:'alice',mine:[first,{...first,id:'b',slug:'other',activity:{...activity,received:false},localReview:null}],reviews:[]})));
 render(<HubPublications/>);
 await screen.findByText('本机考察完成');
 expect(screen.getByText('无成交 · 空仓')).toBeTruthy();
 expect(screen.getByText(/未收到日结/)).toBeTruthy();
 expect(screen.getByText(/日结待核验/)).toBeTruthy();
 expect(screen.getByText(/未查到当日/)).toBeTruthy();
});
it('私仓冲突必须确认且绑定双方摘要，不上传对话内容',async()=>{
 const conflict={requestId:'request',local:'local-digest',release:'1.0.1',slot:'2026-12-13'};
 const sent:unknown[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({queued:true});}
  return Response.json({owner:'alice',mine:[{...work,conflict}],reviews:[]});
 }));
 render(<HubPublications/>);
 fireEvent.click(await screen.findByText('以本机策略追加新版本'));
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('确认操作'));
 await screen.findByText('已加入同步队列，待服务器确认');
 expect(sent).toEqual([{action:'resolve-private',botId:work.id,slug:work.slug,requestId:'request',digest:work.digest,local:conflict.local}]);
});
it('同版统计单独确认，提交仅含安装号和授权选择',async()=>{
 const sent:unknown[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({enabled:true});}
  return Response.json({owner:'alice',mine:[],reviews:[],samples:[{slug:'demo',handle:'chives',version:'1',enabled:false,request_id:'a'}]});
 }));
 render(<HubPublications/>);
 fireEvent.click(await screen.findByText('参与同版统计'));
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('确认操作'));
 await waitFor(()=>expect(sent).toEqual([{action:'sample-consent',enabled:true,requestId:'a'}]));
});
it('本人私仓恢复前确认空仓与版本，恢复后不再显示按钮',async()=>{
 const sent:unknown[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({restored:work.slug});}
  return Response.json({owner:'alice',mine:[{...work,can_restore:!sent.length}],reviews:[]});
 }));
 render(<HubPublications/>);
 fireEvent.click(await screen.findByText('恢复到本机'));
 expect(screen.getByText(/新账户无法接续上榜/)).toBeTruthy();
 screen.getByText(/不会复制原持仓/);
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('确认操作'));
 await screen.findByText(/已恢复私仓策略/);
 expect(sent).toEqual([{action:'restore-private',botId:'bot',slug:'test',digest:'hash'}]);
 expect(screen.queryByText('恢复到本机')).toBeNull();
});

it('待审作品翻页后只批准当前摘要，末页为空仍可返回',async()=>{
 const sent:unknown[]=[];
 const review={handle:'author',slug:'late',bot_id:'later',digest:'current',version:'1.0.0',valid:true,package:{}};
 vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({});}
  const second=url.endsWith('?reviewAfter=cursor');
  return Response.json({owner:'chives',mine:[],reviews:second?(sent.length?[]:[review]):[{...review,valid:false,slug:'first'}],
    nextReview:second?undefined:'cursor'});
 }));
 render(<HubPublications/>);
 fireEvent.click(await screen.findByText('下一页待审作品'));
 fireEvent.click(await screen.findByText('批准发行'));
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('确认操作'));
 await screen.findByText('本页已无待审核作品。');
 expect(sent).toEqual([{action:'approve',botId:'later',digest:'current'}]);
 fireEvent.click(screen.getByText('上一页待审作品'));
 await screen.findByText(/first@author/);
});
