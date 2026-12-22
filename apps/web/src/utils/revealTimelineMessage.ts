/** Move just the conversation scrollport. The Dock, navigation, workbench and composer stay put. */
export function revealTimelineMessage(port:HTMLElement, message:HTMLElement):void {
  const frame=port.getBoundingClientRect(), row=message.getBoundingClientRect();
  const dock=port.closest('.app')?.querySelector('.chat-header__dock')?.getBoundingClientRect();
  const inset=Math.min(port.clientHeight/3,Math.max(12,(dock?.bottom??frame.top)-frame.top+12));
  const available=port.clientHeight-inset;
  const fromTop=message.dataset.meetingMinutes==='true'||row.height>=available
    ? inset : inset+Math.max(0,(available-row.height)/2);
  const destination=port.scrollTop+row.top-frame.top-fromTop;
  port.scrollTop=Math.max(0,Math.min(destination,port.scrollHeight-port.clientHeight));
}
