import {useState} from 'react';
import {desk} from './deskApi';

type UsageSummary={
  budget:{enabled:boolean;dailyCalls:number|null;monthlyCalls:number|null};
  calls:{daily:number;monthly:number};
  estimatedFee:number|null;
  events:{usageId:string;taskId:string;service:string;at:string;quantity:number|null;status:string}[];
};

export function FundUsagePanel({botId}:{botId:string}){
  const endpoint='fund-bot-usage?botId='+encodeURIComponent(botId);
  const [summary,setSummary]=useState<UsageSummary>();
  const [daily,setDaily]=useState('');
  const [monthly,setMonthly]=useState('');
  const [enabled,setEnabled]=useState(true);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  async function read(method='GET'){
    setBusy(true);setMessage('');
    try{
      const value=await desk<UsageSummary>(endpoint,method,method==='PUT'?{
        enabled,dailyCalls:daily===''?null:Number(daily),monthlyCalls:monthly===''?null:Number(monthly),
      }:undefined);
      setSummary(value);
      setEnabled(value.budget.enabled);
      setDaily(value.budget.dailyCalls?.toString()??'');
      setMonthly(value.budget.monthlyCalls?.toString()??'');
      if(method==='PUT')setMessage('模型调用预算已保存');
    }catch(error){setMessage(error instanceof Error?error.message:'用量暂时无法读取');}
    finally{setBusy(false);}
  }
  return <details onToggle={event=>{
    if(event.currentTarget.open&&!summary&&!busy)void read();
  }}>
    <summary>后台用量与预算</summary>
    {busy&&!summary&&<p role="status">正在读取用量…</p>}
    {summary&&<>
      <p>自动模型调用受全局和单个 Bot 额度共同限制。填 0 只停止新的自动模型调用。手动聊天和会议另计。</p>
      <p>自动模型调用今日 {summary.calls.daily} 次，本月 {summary.calls.monthly} 次。</p>
      <p>{summary.estimatedFee===null?'当前没有适用费率。':'预计费用 '+summary.estimatedFee}</p>
      <form onSubmit={event=>{event.preventDefault();void read('PUT');}}>
        <label><input type="checkbox" checked={enabled} onChange={event=>setEnabled(event.target.checked)}/>自动运行此 Bot（包括经营和复盘）</label>
        <label>每天最多调用<input type="number" min={0} max={1_000_000} value={daily} placeholder="不限" onChange={event=>setDaily(event.target.value)}/></label>
        <label>每月最多调用<input type="number" min={0} max={1_000_000} value={monthly} placeholder="不限" onChange={event=>setMonthly(event.target.value)}/></label>
        <div className="bot-info__actions">
          <button type="submit" disabled={busy}>保存预算</button>
          <button type="button" disabled={busy} onClick={()=>void read()}>刷新用量</button>
        </div>
      </form>
      {!!summary.events.length&&<ul aria-label="近期调用">
        {summary.events.slice(0,10).map(row=><li key={row.usageId+'/'+row.taskId}>
          {new Date(row.at).toLocaleString('zh-CN')} · {row.service==='model'?'模型':row.service==='strategy-scan'?'共享策略计算':'共享行情'} · {
          row.status==='known'?row.quantity+(row.service==='model'?' token':' 次') :
            row.status==='unavailable'?'行情不可用':'用量待核'}
        </li>)}
      </ul>}
    </>}
    {message&&<p role="status">{message}</p>}
  </details>;
}
