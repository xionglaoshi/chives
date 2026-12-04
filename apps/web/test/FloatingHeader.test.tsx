import {fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {Dock} from '../src/components/Dock';

afterEach(()=>{localStorage.clear();vi.unstubAllGlobals();});
it('keeps search, notifications and watch reminders in the Dock',()=>{
  const search=vi.fn();
  render(<Dock initialization={[]} onInitialize={vi.fn()} bots={[]} notifications={[]}
    searchOpen={false} onSearch={search} onMarkAllRead={vi.fn()} onOpenNotification={vi.fn()}
    watchInbox={{revision:0,unread:0,open:vi.fn(),read:vi.fn()}}/>);
  fireEvent.click(screen.getByRole('button',{name:'搜索'}));
  expect(search).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button',{name:'通知'}));
  expect(screen.getByRole('dialog',{name:'通知'})).toBeTruthy();
  fireEvent.keyDown(document,{key:'Escape'});
  expect(screen.queryByRole('dialog',{name:'通知'})).toBeNull();
  expect(screen.getByRole('button',{name:'盯盘'})).toBeTruthy();
});
