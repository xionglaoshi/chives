import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {jsonResponse,makeBot} from './testUtils';
import {FundDashboard} from '../src/components/FundDashboard';
import {ArchiveButton} from '../src/components/FundArchive';

const bot=makeBot({id:'demo_fund',type:'fund',hired:true,name:'测试基金'});
const date='2026-12-28';
const day={date,cash:1010,equity:1010,positions:[],pending:[],gaps:[],review:[]};
const pulse={initial:1000,days:2,trades:0,last:day,absent:2,status:'running',changes:[],
  fundNetAssetValue:1.01,series:[['2026-12-25',1000,100,0,0,0],[date,1010,104,0,0,1]]};
const info={instance:'test-instance',uploadable:true,release:'1.0',sync:{uid:'test',ack:1,requested:1}};
function mock(){
  const requests:string[]=[];
  vi.stubGlobal('fetch',async(input:string,init?:RequestInit)=>{
    const url=new URL(input,'http://localhost');
    const view=url.searchParams.get('view');
    requests.push(view??url.pathname);
    if(url.pathname.endsWith('fund-archive')){
      if(init?.method==='POST'){
        expect(JSON.parse(String(init.body))).toEqual({instance:info.instance});
        return jsonResponse({ack:1,requested:2,problem:'等待服务器确认'});
      }
      return jsonResponse(info);
    }
    if(view==='trend')return jsonResponse({series:pulse.series});
    if(view==='pulse')return jsonResponse(pulse);
    if(view==='day')return jsonResponse({...day,trades:[]});
    if(view==='selection')return jsonResponse({date,complete:true,counts:{research:1,plans:1,sell:0,exits:0,trades:0,ordered:0,qualified:0},
      rows:[{code:'600519.SH',name:'样本股',category:'等待买点',price:55}],total:1});
    return jsonResponse({});
  });
  return requests;
}
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
function dialog(){
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value(this:HTMLDialogElement){this.open=true;}});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value(this:HTMLDialogElement){this.open=false;}});
}
it('loads only current cards until a date or a historical screen is requested',async()=>{
  dialog();const calls=mock();
  render(<FundDashboard bot={bot} select={undefined} diagnostics={<p>诊断已载入</p>}/>);
  expect(await screen.findByText('样本股')).toBeTruthy();
  expect(await screen.findByText('1.0100')).toBeTruthy();
  expect(calls.sort()).toEqual(['pulse','selection']);
  expect(screen.queryByText('诊断已载入')).toBeNull();
  expect(screen.queryByText('今年以来')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'历史选股与诊断'}));
  expect(await screen.findByText('诊断已载入')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/历史回看/}));
  const panel=await screen.findByRole('dialog',{name:'历史回看'});
  expect(await within(panel).findByText('当日持仓')).toBeTruthy();
  expect(calls).toContain('day');
  fireEvent.click(within(panel).getByRole('button',{name:/关闭/}));
  expect(screen.queryByRole('dialog')).toBeNull();
});
it('shows all nine archive areas and never treats queued uploads as accepted',async()=>{
  dialog();const requests=mock();
  render(<ArchiveButton bot={bot}/>);
  expect(requests).toHaveLength(0);
  fireEvent.click(screen.getByRole('button',{name:'Bot档案'}));
  const tabs=await screen.findByRole('navigation',{name:'档案分区'});
  expect(within(tabs).getAllByRole('button')).toHaveLength(9);
  await screen.findByText('1.0100');
  fireEvent.click(screen.getByRole('button',{name:'档案上传'}));
  expect(await screen.findByText('等待服务器确认')).toBeTruthy();
  expect(screen.queryByText(/服务器已确认/)).toBeNull();
});
