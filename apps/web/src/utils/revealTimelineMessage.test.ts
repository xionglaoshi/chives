// @vitest-environment jsdom

import {expect,it} from 'vitest';
import {revealTimelineMessage} from './revealTimelineMessage';

it('moves only the chat, aligns a long report below the dock, and leaves later scrolling to the user',()=>{
 const shell=document.createElement('div'),port=document.createElement('div'),msg=document.createElement('div'),dock=document.createElement('div');
 shell.className='app';dock.className='chat-header__dock';shell.append(dock,port);port.append(msg);
 Object.defineProperties(port,{clientHeight:{value:600},scrollHeight:{value:2700}});
 port.getBoundingClientRect=()=>({top:0} as DOMRect);dock.getBoundingClientRect=()=>({bottom:52} as DOMRect);
 msg.getBoundingClientRect=()=>({top:800,height:900} as DOMRect);
 revealTimelineMessage(port,msg);expect(port.scrollTop).toBe(736);expect(shell.scrollTop).toBe(0);
 port.scrollTop=475;expect(port.scrollTop).toBe(475);
 msg.getBoundingClientRect=()=>({top:120,height:160} as DOMRect);revealTimelineMessage(port,msg);
 expect(port.scrollTop).toBe(343);expect(shell.scrollTop).toBe(0);
});
