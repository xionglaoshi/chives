type Measurement={annual:number;accuracy:number|null;wins:number;exits:number;drawdown:number;proxy:number};
type Experiment={id:string;hypothesis:string;reason:string;recent:Measurement;full:Measurement;worst:number};
type Study={version:string;round:number;start:string;split:string;through:string;proxy:boolean;
  candidates:Experiment[];baseline:Experiment;leader:string|null;proposal:string|null};
export type LabData={
  evolution?:{round:number;at:string;note:string;history:string[]};
  study?:{status:string;report?:Study;error?:string;draft?:string;next:string;
    history:{at:string;version:string;round:number;digest:string;summary:string}[]};
  revisions:{id:string;at:string;reason:string;effectiveDay?:string;version:string}[];
  drafts?:{id:string;reason:string;source?:{kind:string};trial?:{result?:string;settled?:number;days?:number;sales?:number}}[];scheduled?:{id:string;toVersion:string};
};
const pct=(value:number|null)=>value===null?'无退出样本':(value*100).toFixed(2)+'%';
const date=(stamp:string)=>new Date(stamp).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'});
function MetricLine({value}:{value:Measurement}){
  return <>准确率 {pct(value.accuracy)}（{value.wins}/{value.exits}） · 年化 {pct(value.annual)} · 回撤 {pct(value.drawdown)}</>;
}
export function FundLabView({lab,version,expanded}:{lab:LabData;version?:string|undefined;expanded?:boolean}){
  const {study,revisions,drafts,scheduled,evolution}=lab;
  const report=study?.report?.version===version?study?.report:undefined;
  const winner=report?.candidates.find(c=>c.id===report.leader);
  const rejected=report?.candidates.filter(c=>!['待独立回放','保留待补证'].includes(c.reason)).length??0;
  const status=study?.status==='failed'?'待重试':study?.status==='running'?'回测中':report?'已复测':evolution?'自主研究第 '+evolution.round+' 轮':'等待当前版本研究';
  return <details className="fund-lab" open={expanded}>
    <summary>策略优化 · {report?'第 '+report.round+' 轮 · ':''}{status}
      {report&&<> · 已比较 {report.candidates.length} 组 · 淘汰 {rejected} 组</>} · 版本记录</summary>
    <div className="fund-lab-body">
      {evolution&&<><strong>虚拟盘策略进化 · 每 7 天一轮</strong>
        <p>{evolution.note}</p>
        <p>用户建议与自主假设均需同源模拟。至少 40 个交易日、5 笔卖出，前后段盈利且全期和后段优于原版，才自动安排换版。回撤增加不单独否决。</p>
        <details><summary>验证记录</summary>{evolution.history.map((line,i)=><p key={i}>{line}</p>)}</details></>}
      {study?.error&&<p role="status">{study.error}</p>}
      {report&&<>
        <strong>当前版本 · {report.start} 至 {report.through}</strong>
        <p><MetricLine value={report.baseline.full}/></p>
        <p>准确率按扣费后盈利卖出笔数计算，年化含未平仓市值。模拟成交，{report.baseline.full.proxy} 次使用开盘价代理。{report.proxy?'财务或行业资料为历史重建。':''}</p>
        <strong>同期比较 · {report.split} 至 {report.through}</strong>
        <p>当前策略&#x3000;<MetricLine value={report.baseline.recent}/></p>
        {winner&&<p>研究候选（未启用）&#x3000;{winner.hypothesis}<br/><MetricLine value={winner.recent}/> · {winner.reason}</p>}
        <details><summary>本轮全部假设与结论</summary>
          {report.candidates.map(c=><p key={c.id}>{c.hypothesis}<br/><MetricLine value={c.recent}/><br/>
            压力最低年化 {pct(c.worst)} · {c.reason==='待独立回放'?(study?.draft&&report.proposal===c.id?'已提交版本草案':'研究保留，未启用'):c.reason==='保留待补证'?c.reason:'淘汰 · '+c.reason}</p>)}
        </details>
      </>}
      {study&&study.status!=='running'&&<p>预计下次检查 {date(study.next)}，交易时段顺延。</p>}
      <strong>正式版本 · {version??'待初始化'}</strong>
      {scheduled&&<p>已批准，等待切换至 {scheduled.toVersion}</p>}
      {drafts?.map(d=><p key={d.id}>{d.source?.kind==='conversation'?'用户建议':d.source?'研究提案':'待审'} · {d.reason}
        {d.trial?.result&&<><br/>候选结算 {d.trial.settled}/{d.trial.days} 日 · 模拟卖出 {d.trial.sales} 笔 · {d.trial.result}</>}</p>)}
      {!revisions.length&&<p>暂无正式版本变更</p>}
      {revisions.slice().reverse().map(v=><p key={v.id}>{v.effectiveDay??date(v.at)} · {v.version}<br/>{v.reason}</p>)}
      {!!study?.history.length&&<details><summary>近期研究记录</summary>
        {study.history.map(h=><p key={h.digest}>{date(h.at)} · 第 {h.round} 轮 · {h.version}<br/>{h.summary}</p>)}
      </details>}
    </div>
  </details>;
}
export function LabHeadline({lab,version}:{lab:LabData;version?:string|undefined}){
  const report=lab.study?.report;
  if(!report||report.version!==version)return null;
  const m=report.baseline.full;
  return <small className="fund-backtest">回测准确率 {pct(m.accuracy)} · 历史年化 {pct(m.annual)}
    {m.exits<10?' · 样本少':''}{report.proxy?' · 代理数据':''}</small>;
}
