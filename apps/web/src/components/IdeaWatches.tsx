import {TaskLogs} from './TaskLogs';
import {useEffect,useState} from 'react';
import {describeRule,ops} from './IdeaRule';
import type {Rule} from './IdeaTrial';
import {desk} from './deskApi';

type Watch={watch:string;trial:string;label:string;enabled:number;cursor:string;rule:Rule;
 notes:{day:string;kind:string;detail:string;code:string}[]};
function noteText(n:Watch['notes'][number],r:Rule){
 if(n.kind!=='新触发')return n.detail;
 try{
   const checks=JSON.parse(n.detail);
   return checks.map((c:{value:number;limit:number},i:number)=>{
     const percent=i===1&&r.filter==='return';
     const format=(v:number)=>Number.isFinite(v)?Number((v*(percent?100:1)).toFixed(5))+(percent?'%':''):'缺数';
     return (i?'筛选':'收盘')+' '+format(c.value)+' '+ops[i?r.op:r.compare]+' '+format(c.limit);
   }).join(' · ');
 }catch{return '旧记录缺少可读的指标明细';}
}
export function IdeaWatches({trial}:{trial?:string}){
 const [log,openLog]=useState<Watch|null>(null);
 const [items,set]=useState<Watch[]>([]);
 const [busy,wait]=useState(false);
 const [error,notice]=useState('');
 async function send(action:string,fields:object={}){
   wait(true);notice('');
   try{
     const data=await desk<{items:Watch[]}>('ideas','POST',{action,...fields});
     set(data.items.filter(w=>!trial||w.trial===trial));
   }catch(e){notice(String(e));}finally{wait(false);}
 }
 useEffect(()=>{void send('watchList');},[trial]);
 return <section style={{overflowWrap:'anywhere'}}>
 {trial&&!items.length&&<button disabled={busy} onClick={()=>void send('follow',{trial})}>下次出现告诉我</button>}
 {trial&&<p>收盘后在本机任务管理中记录，暂停期间跳过新信号，恢复后按原到期日补记已有信号的结果。不向外发送。更改规则请另做试算。</p>}
 {error&&<p role="alert">{error}</p>}
 {!trial&&!!items.length&&<strong>观点跟踪</strong>}
 {log&&<TaskLogs title={log.label} entries={log.notes.map(n=>({at:n.day,title:n.code+' '+n.kind,detail:noteText(n,log.rule)}))} close={()=>openLog(null)}/>}
 {items.map(w=><div key={w.watch} className="idea-watch-row"><details style={{flex:1,minWidth:0,marginBlock:12,padding:16,borderRadius:12,border:'1px solid #8885'}}>
  <summary style={{cursor:'pointer'}}>{w.label} · {w.enabled?'跟踪中':'已暂停'} · 截至 {w.cursor} · {w.notes.length} 条近期记录</summary>
  <p><button disabled={busy} onClick={()=>void send('watchEdit',{watch:w.watch,label:w.label,enabled:!w.enabled})}>{w.enabled?'暂停':'继续'}</button>{' '}
  <button disabled={busy} onClick={()=>{const label=window.prompt('任务名称',w.label)?.trim();if(label)void send('watchEdit',{watch:w.watch,label,enabled:!!w.enabled});}}>编辑名称</button>{' '}
  <button disabled={busy} onClick={()=>{if(window.confirm('删除观察任务及其提醒记录？历史试算仍会保留。'))void send('unfollow',{watch:w.watch});}}>删除</button></p>
  <p>固定条件 · {describeRule(w)}</p>
  <button disabled={busy} onClick={()=>void send('watchList')}>刷新跟踪记录</button>
  {w.notes.map((n,i)=><p key={i}>{n.day}&#x3000;{n.code}&#x3000;<b>{n.kind}</b>&#x3000;{noteText(n,w.rule)}</p>)}
 </details>{!trial&&<button type="button" aria-label={'查看日志 '+w.label} onClick={()=>openLog(w)}>日志</button>}</div>)}
 </section>;
}
