import {useState} from 'react';
import {desk} from './deskApi';
type Group={count:number;valid:number;up:number;average:number|null};
type Card={snapshot?:string;start:string;end:string;window:number;all:Group;included:Group;excluded:Group;digest:string;mode:string};
function stats(g:Group){
 return g.valid?'有效 '+g.valid+' / '+g.count+'　上涨 '+g.up+'　平均 '+g.average?.toFixed(2)+'%':'无有效样本';
}
export function Picture({card,question,poolSize}:{card:Card;question:string;poolSize:number}){
 function draw(blind:boolean){
   const c=document.createElement('canvas');c.width=1100;c.height=650;
   const ctx=c.getContext('2d')!;
   ctx.fillStyle='#f5f7f5';ctx.fillRect(0,0,c.width,c.height);
   ctx.fillStyle='#10553f';ctx.fillRect(0,0,14,c.height);
   const line=(text:string,y:number,size=30,color='#212926')=>{
     ctx.fillStyle=color;ctx.font='500 '+size+'px sans-serif';ctx.fillText(text,60,y,970);
   };
   line('Chives   /   '+(blind?'选股挑战':'验证结果'),76,36,'#10553f');
   line(question,160,35);
   line('股票池 '+poolSize+' 只 · '+card.start+' 至 '+card.end+'  ·  次日开盘至第 '+card.window+' 个交易日收盘',220,25);
   if(blind){
     line('加上筛选条件后，平均涨跌幅会更高吗？',340,42);
     line('会更高　　　　会更低　　　　差不多',450);
   }else{
     line('全部信号　'+stats(card.all),315);
     line('通过筛选　'+stats(card.included),387,32,'#10553f');
     line('未通过　　'+stats(card.excluded),459);
   }
   line('历史信号观察 · 未计费用 · 非账户收益 · 样本可能重叠',560,25);
   line('研究版本 '+card.digest.slice(0,16),605,21);
   const a=document.createElement('a');a.download=blind?'Chives挑战.png':'Chives结果.png';a.href=c.toDataURL();a.click();
 }
 return <footer><button onClick={()=>draw(true)}>保存挑战卡</button><button onClick={()=>draw(false)}>保存结果卡</button></footer>;
}

type Publication={card:Card|null;linked?:boolean;delivery?:'confirmed'|'queued'|'rejected';unavailable?:boolean};
export function MarketIdea({author,bot,version,strategy}:{strategy:{execution?:unknown;mechanical?:unknown};author:string;bot:string;version:string}){
 const [data,set]=useState<Publication>();
 const [busy,wait]=useState(false);
 const [preview,review]=useState(false);
 const [visible,reveal]=useState(false);
 const [message,notice]=useState('');
 async function call(action:string){
   wait(true);notice('');
   try{
     const response=await desk<Publication>('idea-card','POST',{author,bot,version,action});
     set(response);
     review(action==='preview'||(action==='publish'&&response.delivery!=='confirmed'));
     reveal(action!=='read');
     if(action==='publish'&&response.delivery==='confirmed')notice('市场已确认研究摘要。');
     if(action==='cancelRetry')notice('已停止后续补传。已送达的公开记录仍会保留。');
   }catch(e){notice(String(e));}finally{wait(false);}
 }
 const c=data?.card;
 async function fork(){
   if(!c?.snapshot)return;
   wait(true);notice('');
   try{
     const m=strategy.mechanical as {metrics:{line:{kind:string;sessions:number};factor:{kind:string;sessions:number}};buy:{op:string;right:unknown}[]};
     const {start,end,window:period,snapshot}=c;
     const {line,factor}=m.metrics;
     const rule={metric:line.kind,period:line.sessions,compare:m.buy[0]!.op,filter:factor.kind,length:factor.sessions,op:m.buy[1]!.op,threshold:m.buy[1]!.right};
     const codes=(strategy.execution as {allowCodes:string[]}).allowCodes;
     const row=await desk<{id:string}>('ideas','POST',{action:'fork',version,setup:{rule,codes,start,end,window:period,snapshot}});
     sessionStorage.setItem('chives.idea.fork',row.id);
     window.location.hash='/workspace/ideas';
   }catch{notice('无法识别这版策略的入选条件。');}finally{wait(false);}
 }
 return <details onToggle={e=>{if(e.currentTarget.open&&!data&&!busy)void call('read');}}>
  <summary>观点验证 · 历史信号挑战</summary>
  {busy&&<p>正在核对版本…</p>}
  {message&&<p role="status">{message}</p>}
  {data?.unavailable?<p>市场暂不支持研究摘要或连接中断，暂时无法核对公开记录。</p>:!c&&data&&<p>此版本暂无公开摘要。</p>}
  {data?.delivery==='queued'&&<p role="status">研究摘要尚未获确认，已在本机排队。Bot 交易记录单独同步。</p>}
  {data?.delivery==='rejected'&&<p role="status">摘要被拒绝或回执不匹配，自动补传已停止。请检查身份、版本及市场服务。</p>}
  {(data?.unavailable||data?.delivery==='queued'||data?.delivery==='rejected'||(!data&&message))&&
   <button disabled={busy} onClick={()=>void call('read')}>重新核对摘要</button>}
  {data?.delivery==='queued'&&<button disabled={busy} onClick={()=>void call('cancelRetry')}>停止补传</button>}
  {data?.linked&&!c&&<button disabled={busy} onClick={()=>void call('preview')}>预览公开摘要</button>}
  {c&&<>
   <p>{c.start} 至 {c.end} · 次日开盘至第 {c.window} 个交易日收盘 · 历史信号，未计费用。用户上报，独立于模拟账户。</p>
   {!visible?<><p>加入筛选后，平均涨跌幅提高了吗？</p>{['提高','降低','差不多'].map(v=><button key={v} onClick={()=>{notice('你的判断 · '+v);reveal(true);}}>{v}</button>)}</>:
   <><p>全部&#x3000;{stats(c.all)}</p><p>通过&#x3000;{stats(c.included)}</p><p>未通过&#x3000;{stats(c.excluded)}</p>
   <small style={{overflowWrap:'anywhere'}}>{c.mode==='strict'?'盘口回放':'日线估算'} · 版本 {c.digest}</small></>}
   {visible&&!preview&&c.snapshot&&<button disabled={busy} onClick={()=>void fork()}>复制条件到本机复算</button>}
   {preview&&<><p>只发送上述统计、区间、窗口、模式及版本摘要，与本 Bot 的公开版本永久关联。原始材料和聊天记录留在本机。确认后如遇断网，本机将每五分钟重试，可停止补传。</p>
   <button disabled={busy} onClick={()=>void call('publish')}>{data?.delivery==='queued'?'立即重试':'确认公开研究摘要'}</button>
   <button disabled={busy} onClick={()=>void call('read')}>返回公开记录</button></>}
  </>}
 </details>;
}
