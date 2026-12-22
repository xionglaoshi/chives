import {useEffect,useRef} from 'react';
import {confirmAdviceRead} from '../api/client';
export type AdviceTarget={bot:string;message:string};
const empty:readonly AdviceTarget[]=[];

export function useAdviceRead(target:AdviceTarget|null,active:boolean,done:(t:AdviceTarget)=>void,unread:readonly AdviceTarget[]=empty){
 const acknowledged=useRef(new Set<string>());
 useEffect(()=>{
  if(!active||(!target&&!unread.length))return;
  const candidates=new Map(unread.map(t=>[t.message,t]));
  if(target)candidates.set(target.message,target);
  const starts=new Map<string,number>();
  const reset=()=>starts.clear();
  function visible(id:string){
    const anchor=document.getElementById('timeline-message-'+id)??document.querySelector('[data-message-id="'+CSS.escape(id)+'"]');
    const el=anchor?.querySelector('.timeline__bot-message > div:first-child, .timeline__deliverable')??anchor;
    const clip=el?.closest('.timeline__scroll');if(!el||!clip)return false;
    const rect=el.getBoundingClientRect(),r=clip.getBoundingClientRect();
    const left=Math.max(r.left,rect.left,0),right=Math.min(r.right,rect.right,innerWidth);
    const top=Math.max(r.top,rect.top,0),bottom=Math.min(r.bottom,rect.bottom,innerHeight);
    if(right-left<8||bottom-top<Math.min(40,rect.height*.7))return false;
    return [.22,.5,.78].some(p=>el.contains(document.elementFromPoint((left+right)/2,top+(bottom-top)*p)));
  }
  function tick(){
    if(document.visibilityState!=='visible'||!document.hasFocus()){reset();return;}
    const now=performance.now();
    for(const [id,t] of candidates){
      if(acknowledged.current.has(id))continue;
      if(!visible(id)){starts.delete(id);continue;}
      const start=starts.get(id);
      if(start===undefined){starts.set(id,now);continue;}
      if(now-start<5000)continue;
      starts.delete(id);acknowledged.current.add(id);
      void confirmAdviceRead(t.bot,id).then(result=>{
        if(result.ok)done(t);else acknowledged.current.delete(id);
      }).catch(()=>acknowledged.current.delete(id));
    }
  }
  function scroll(){for(const id of starts.keys())if(!visible(id))starts.delete(id);}
  function outside(e:Event){
    const message=e.target instanceof Element?e.target.closest<HTMLElement>('[data-message-id]')?.dataset.messageId:null;
    for(const id of starts.keys())if(message!==id)starts.delete(id);
  }
  const timer=window.setInterval(tick,150);
  document.addEventListener('scroll',scroll,true);window.addEventListener('blur',reset);document.addEventListener('visibilitychange',reset);
  document.addEventListener('pointerdown',outside,true);document.addEventListener('focusin',outside,true);window.addEventListener('hashchange',reset);
  return ()=>{clearInterval(timer);document.removeEventListener('scroll',scroll,true);window.removeEventListener('blur',reset);
   document.removeEventListener('visibilitychange',reset);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside,true);window.removeEventListener('hashchange',reset);};
 },[target,active,done,unread]);
}
