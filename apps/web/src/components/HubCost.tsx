import {useState} from 'react';

export type UsageReport={from:string;through:string;calls:number;measured:number;tokens:number|null;scans:number;quotes:number};
export function HubCost({usage}:{usage?:UsageReport|null|undefined}){
 const [rate,setRate]=useState('');
 if(!usage)return <section><h3>运行成本</h3><p>暂无公开的近期用量，无法估算费用。</p></section>;
 const partial=usage.measured<usage.calls;
 const estimate=usage.tokens!==null&&rate.trim()!==''&&Number(rate)>=0?usage.tokens*Number(rate)/1e6:null;
 return <section className="hub-records">
  <h3>运行成本</h3>
  <small>作者提供 · {usage.from} 至 {usage.through} · 近 30 个完整自然日</small>
  <div className="hub-stats">
   <span>模型调用<b>{usage.calls} 次</b></span>
   <span>已计量 Token<b>{usage.tokens===null?'未知':usage.tokens.toLocaleString('zh-CN')}</b></span>
   <span>共享行情请求<b>{usage.quotes} 次</b></span>
   <span>策略扫描<b>{usage.scans} 次</b></span>
  </div>
  {partial&&<p>有 {usage.calls-usage.measured} 次模型调用缺少用量回执，未计入估算。</p>}
  {usage.tokens!==null&&<>
   <label>综合单价（元／百万 Token）<input type="number" min="0" step="any" value={rate} onChange={e=>setRate(e.target.value)}/></label>
   {estimate!==null&&Number.isFinite(estimate)&&<output>{partial?'已计量部分':'模型用量'}估算 ¥{estimate.toFixed(4)}</output>}
   <p><small>按你填写的单价在本机估算，仅含已计量的模型调用，不含行情服务费和订阅费。</small></p>
  </>}
 </section>;
}
