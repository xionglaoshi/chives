// @vitest-environment jsdom
import {renderHook,act} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {confirmAdviceRead} from '../api/client';
import {useAdviceRead} from './useAdviceRead';
vi.mock('../api/client',()=>({confirmAdviceRead:vi.fn().mockResolvedValue({ok:true})}));
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();vi.clearAllMocks();document.body.innerHTML='';});
it('requires five visible seconds and cancels a partial visit on leaving the tab',async()=>{
 vi.useFakeTimers();
 const box=document.createElement('section');box.className='timeline__scroll';const row=document.createElement('div');
 row.dataset.messageId='first';box.append(row);document.body.append(box);
 const rect={x:20,y:20,top:20,bottom:120,left:20,right:220,width:200,height:100,toJSON:()=>({})};
 vi.spyOn(row,'getBoundingClientRect').mockReturnValue(rect);vi.spyOn(box,'getBoundingClientRect').mockReturnValue(rect);
 vi.spyOn(document,'hasFocus').mockReturnValue(true);vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
 Object.defineProperty(document,'elementFromPoint',{value:()=>row,configurable:true});
 vi.stubGlobal('CSS',{escape:(s:string)=>s});
 const done=vi.fn();const target={bot:'ceo',message:'first'};
 const r=renderHook(({active})=>useAdviceRead(target,active,done),{initialProps:{active:true}});
 act(()=>vi.advanceTimersByTime(4000));vi.mocked(document.hasFocus).mockReturnValue(false);window.dispatchEvent(new Event('blur'));
 act(()=>vi.advanceTimersByTime(10000));expect(confirmAdviceRead).not.toHaveBeenCalled();
 vi.mocked(document.hasFocus).mockReturnValue(true);
 act(()=>vi.advanceTimersByTime(4999));expect(confirmAdviceRead).not.toHaveBeenCalled();
 await act(async()=>{await vi.advanceTimersByTimeAsync(600);});expect(confirmAdviceRead).toHaveBeenCalledExactlyOnceWith('ceo','first');
 r.unmount();vi.unstubAllGlobals();
});
