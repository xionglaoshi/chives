// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {PublicEntry} from '../src/components/PublicEntry';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('starts with a blank address and no public link, even with an obsolete gateway response',async()=>{
 const api=vi.fn(async()=>Response.json({servers:[],legacy:{url:'https://old.example/chives'}}));
 vi.stubGlobal('fetch',api);await act(async()=>{render(<PublicEntry/>);});
 const ip=screen.getByLabelText('服务器 IP') as HTMLInputElement;
 expect(ip.value).toBe('');expect(ip.placeholder).toBe('');
 expect(screen.queryByRole('link')).toBeNull();expect(screen.queryByText('现有公网入口')).toBeNull();
 expect(screen.getByText('输入 IP 和有效后缀后显示')).toBeTruthy();
 fireEvent.change(ip,{target:{value:'192.0.2.9'}});
 expect(screen.getByText('https://192.0.2.9/chives')).toBeTruthy();
 expect(api).toHaveBeenCalledTimes(1);
});
it('only links to the verified server in this installation',async()=>{
 const url='https://192.0.2.9/research';
 vi.stubGlobal('fetch',async()=>Response.json({servers:[{id:'mine',ip:'192.0.2.9',port:22,user:'owner',suffix:'research',url,verified:'2026-12-04',state:'ready'}]}));
 await act(async()=>{render(<PublicEntry/>);});
 expect(screen.getAllByRole('link').map(a=>a.getAttribute('href'))).toEqual([url]);
});

it.each([true,false])('reports the actual SSH login result (%s)',async authenticated=>{
 const pin='SHA256:sample';
 const api=vi.fn(async(_url:string, options:RequestInit)=>{
  if(options.method==='GET')return Response.json({servers:[]});
  const request=JSON.parse(String(options.body));
  if(request.action==='fingerprint')return Response.json({pin});
  return authenticated?Response.json({ok:true}):Response.json({error:{message:'wrong password'}},{status:400});
 });
 vi.stubGlobal('fetch',api);
 await act(async()=>{render(<PublicEntry/>);});
 fireEvent.change(screen.getByLabelText('服务器 IP'),{target:{value:'192.0.2.9'}});
 fireEvent.change(screen.getByLabelText('SSH 账号'),{target:{value:'owner'}});
 fireEvent.change(screen.getByLabelText('SSH 密码'),{target:{value:'example-password'}});
 const test=()=>act(async()=>{fireEvent.click(screen.getByRole('button',{name:'测试'}));});
 await test();
 expect(screen.queryByText('可以成功连通')).toBeNull();
 expect(JSON.parse(String(api.mock.calls[1]![1].body))).not.toHaveProperty('password');
 fireEvent.click(screen.getByRole('checkbox'));
 await test();
 expect(screen.getByText(authenticated?'可以成功连通':'无法连通')).toBeTruthy();
 expect(JSON.parse(String(api.mock.calls[2]![1].body))).toMatchObject({action:'test',user:'owner',password:'example-password',pin});
 if(!authenticated){
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'添加',exact:true}));});
  expect(screen.getByText('信息错误，请核对服务器地址、端口、账号、密码等信息后重试')).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(3);
 }
});
