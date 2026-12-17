import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {HubDevices} from '../src/components/HubDevices';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('只撤销用户确认的其他设备，保留当前会话',async()=>{
 const sent:unknown[]=[];
 const current={id:'local',current:true,registered_at:'2026-12-16T01:00:00Z',expires_at:'2026-12-17T01:00:00Z'};
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST'){sent.push(JSON.parse(String(init.body)));return Response.json({revoked:true});}
  return Response.json({owner:'trial',devices:sent.length?[current]:[current,{...current,id:'second',current:false,expires_at:'2000-01-01T00:00:00Z'}]});
 }));
 const refresh=vi.fn();
 render(<HubDevices onRevoked={refresh}/>);
 fireEvent.click(await screen.findByText('登录设备 · trial · 2 台'));
 expect(screen.getByText(/凭证已过期/)).toBeTruthy();
 fireEvent.click(screen.getByText('撤销登录'));
 expect(sent).toEqual([]);
 fireEvent.click(screen.getByText('确认撤销此设备'));
 await waitFor(()=>expect(screen.queryByText('撤销登录')).toBeNull());
 expect(refresh).toHaveBeenCalledTimes(1);
 expect(sent).toEqual([{device:'second'}]);
 expect(screen.getByText('本机 · local')).toBeTruthy();
});
