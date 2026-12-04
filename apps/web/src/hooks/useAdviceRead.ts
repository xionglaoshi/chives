import {useEffect} from 'react';
import {confirmAdviceRead} from '../api/client';
export type AdviceTarget={bot:string;message:string};
export function useAdviceRead(target:AdviceTarget|null,active:boolean,done:(t:AdviceTarget)=>void){
 useEffect(()=>{
  if(!active||!target)return;
  let start:number|null=null,stopped=false,sending=false;
  const selector='[data-message-id="'+CSS.escape(target.message)+'"]';
  const reset=()=>{start=null;};
  const cancel=()=>{stopped=true;reset();};
  function outside(e:Event){if(e.target instanceof Element&&!e.target.closest(selector))cancel();}
  function visible(){
    if(document.visibilityState!=='visible'||!document.hasFocus())return false;
    const anchor=document.querySelector(selector);
    const el=anchor?.querySelector('.timeline__bot-message, .timeline__deliverable')??anchor;const clip=el?.closest('.timeline__scroll');if(!el||!clip)return false;
    const rect=el.getBoundingClientRect(),r=clip.getBoundingClientRect();
    const left=Math.max(r.left,rect.left,0),right=Math.min(r.right,rect.right,innerWidth);
    const top=Math.max(r.top,rect.top,0),bottom=Math.min(r.bottom,rect.bottom,innerHeight);
    if(right-left<8||bottom-top<Math.min(40,rect.height*.7))return false;
    return [.22,.5,.78].some(p=>el.contains(document.elementFromPoint((left+right)/2,top+(bottom-top)*p)));
  }
  function tick(){if(stopped||sending)return;if(!visible()){reset();return;}
   const now=performance.now();start??=now;if(now-start<5000)return;
   sending=true;void confirmAdviceRead(target!.bot,target!.message).then(()=>{if(!stopped)done(target!);stopped=true;}).catch(()=>{sending=false;reset();});}
  const timer=window.setInterval(tick,150);
  function scroll(){if(!visible())reset();}
  document.addEventListener('scroll',scroll,true);window.addEventListener('blur',cancel);document.addEventListener('visibilitychange',cancel);
  document.addEventListener('pointerdown',outside,true);document.addEventListener('focusin',outside,true);window.addEventListener('hashchange',cancel);
  return ()=>{cancel();clearInterval(timer);document.removeEventListener('scroll',scroll,true);window.removeEventListener('blur',cancel);
   document.removeEventListener('visibilitychange',cancel);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside,true);window.removeEventListener('hashchange',cancel);};
 },[target,active,done]);
}
