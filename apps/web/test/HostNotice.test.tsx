import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HostNotice, useHostStatus } from '../src/components/HostNotice';
import { jsonResponse } from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

const initial={name:'WorkBuddy',selected:'workbuddy',pull:true,linked:false,
  alternatives:[{name:'Codex',id:'codex'}],activity:{waiting:false,queued:0,claimed:0}};
function View(){
  const status=useHostStatus(true);
  return status?.pull?<HostNotice status={status}/>:<span>{status?.name}</span>;
}

it.each(['resolve','reject'])('ignores delayed availability %s after confirmed switch',async outcome=>{
  let replies=0,finish!:()=>void;
  vi.stubGlobal('fetch',vi.fn(async (_url,init)=>{
    if(init?.method==='PUT')return jsonResponse({});
    replies++;
    if(replies===2)return new Promise<Response>((resolve,reject)=>{
      finish=()=>outcome==='resolve'?resolve(jsonResponse(initial)):reject(Error('aborted'));
    });
    return jsonResponse(replies===1?initial:{name:'Codex',pull:false});
  }));
  render(<View/>);
  fireEvent.click(await screen.findByText('切换到 Codex'));
  fireEvent.focus(window);
  expect(replies).toBe(2);
  await act(async()=>fireEvent.click(screen.getByText('确认切换')));
  expect(replies).toBe(3);
  expect(screen.getByText('Codex')).toBeTruthy();
  await act(async()=>finish());
  expect(screen.getByText('Codex')).toBeTruthy();
});

it('keeps the switch failure visible after reading the original host',async()=>{
  vi.stubGlobal('fetch',vi.fn(async (_url,init)=>{
    if(init?.method==='PUT')throw Error('unavailable');
    return jsonResponse(initial);
  }));
  render(<View/>);
  fireEvent.click(await screen.findByText('切换到 Codex'));
  await act(async()=>fireEvent.click(screen.getByText('确认切换')));
  expect(screen.getByRole('alert').textContent).toContain('未能确认切换');
});

it('drops confirmation if another tab switches to a different disconnected agent',()=>{
  const {rerender}=render(<HostNotice status={initial}/>);
  fireEvent.click(screen.getByText('切换到 Codex'));
  expect(screen.getByText('确认切换')).toBeTruthy();
  rerender(<HostNotice status={{...initial,name:'Trae',selected:'trae'}}/>);
  expect(screen.queryByText('确认切换')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('Trae');
});

it('requires a fresh choice after a command temporarily disappears',()=>{
  const {rerender}=render(<HostNotice status={initial}/>);
  fireEvent.click(screen.getByText('切换到 Codex'));
  rerender(<HostNotice status={{...initial,alternatives:[]}}/>);
  rerender(<HostNotice status={initial}/>);
  expect(screen.queryByText('确认切换')).toBeNull();
});
