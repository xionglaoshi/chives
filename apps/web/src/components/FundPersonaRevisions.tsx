import {MarkdownDocument} from './MarkdownDocument';
import {RevisionLimits} from './ExecutionFields';
import {useState} from 'react';
import {CompositeFields,combined} from './CompositeFields';
import {MechanicalFields,MechanicalChanges} from './MechanicalFields';
import {NativeParameterFields} from './NativeParameterFields';
import {desk} from './deskApi';

type RuleFields=Record<string,unknown>;
type CaseFields={ruleCases?:unknown;historyCases?:unknown};
type Draft={id:string;reason:string;package:{persona:string;strategy?:RuleFields}&CaseFields;
  source?:{kind:'market-update';release:string}|{kind:'autonomous';round:number}|{kind:'conversation'}|{kind:'settlement-review'|'historical-study';from:string;through:string}};
type History={digest:string;revisions:{id:string;at:string;effectiveDay?:string}[];
  scheduled?:{id:string};drafts?:{id:string;reason:string}[];strategy?:RuleFields;ruleTemplate?:RuleFields}&CaseFields;
type ReplayRun={settledDays:number;requestedDays:number;trades:{price:number|null;side:string;cost?:number}[];
  checks:{date:string;priced:boolean;strategyData:boolean;decisionComplete:boolean;valuationHash?:string}[];
  observations:{date:string;unquoted:number;origin?:'archived'|'supplied'|'fixture'|'missing';planned?:number}[];
  earningsChecks?:{date:string;decisionComplete?:boolean;reason?:string}[]};
type Replay={receipt:string;status:'verified'|'partial';readyForApproval:boolean;approvalIssue?:string|null;
  baseline?:ReplayRun;proposal?:ReplayRun};

function ruleFields(strategy?:RuleFields,cases?:CaseFields){
  if(!strategy)return {};
  const {execution,nativeParameters,mechanical,composite}=strategy;
  return {execution,nativeParameters,mechanical,composite,ruleCases:cases?.ruleCases,historyCases:cases?.historyCases};
}

export function FundPersonaRevisions({botId,persona,onChange}:{
  botId:string;persona:string;onChange:(value:string)=>void;
}){
  const [show,setShow]=useState(false);
  const [value,setValue]=useState(persona);
  const [reason,setReason]=useState('');
  const [state,setState]=useState<History>();
  const [draft,setDraft]=useState<Draft>();
  const [target,setTarget]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [editRules,setEditRules]=useState(false);
  const [manual,setManual]=useState(0);
  const [ruleText,setRuleText]=useState('');
  const [from,setFrom]=useState('');
  const [through,setThrough]=useState('');
  const [replay,setReplay]=useState<Replay>();
  const endpoint='fund-bot-revisions?botId='+encodeURIComponent(botId);
  const currentRules=JSON.stringify(ruleFields(state?.strategy,state),null,2);
  const templateRules=JSON.stringify(ruleFields(state?.ruleTemplate??state?.strategy,state),null,2);
  const proposedRules=JSON.stringify(ruleFields(draft?.package.strategy,draft?.package),null,2);
  const rulesChanged=!!draft?.package.strategy&&
    JSON.stringify(ruleFields(state?.strategy))!==JSON.stringify(ruleFields(draft.package.strategy));

  function showDraft(value:Draft|undefined){
    setDraft(value);
    setReplay(undefined);
  }

  async function run(operation:()=>Promise<void>){
    setBusy(true);
    setMessage('');
    try{await operation();}
    catch(error){setMessage(error instanceof Error?error.message:'无法处理版本提案');}
    finally{setBusy(false);}
  }

  if(!show)return <><button type="button" disabled={busy} onClick={()=>void run(async()=>{
    setState(await desk<History>(endpoint));
    setValue(persona);
    setShow(true);
  })}>修改人格或交易规则</button>{message&&<p role="alert">{message}</p>}</>;

  return <div className="bot-info__revisions" aria-label="人格和交易规则版本">
    {state?.scheduled&&<p role="status">交易规则已批准，等待下一个完整决策周期生效。</p>}
    {!draft&&<form onSubmit={event=>{
      event.preventDefault();
      void run(async()=>{
        let changes:({strategy:RuleFields}&CaseFields)|{persona:string}={persona:value};
        if(editRules){
          const edits:unknown=JSON.parse(ruleText);
          if(!edits||typeof edits!=='object'||Array.isArray(edits)||Object.keys(edits).some(key=>
            !['execution','nativeParameters','mechanical','composite','ruleCases','historyCases'].includes(key)))throw new Error('请填写规则模板中的字段。');
          const {ruleCases,historyCases,...spec}=edits as RuleFields;
          if((state?.ruleTemplate??state?.strategy)?.composite){
            const result=combined.safeParse(spec.composite);
            if(!result.success)throw new Error(result.error.issues.find(i=>i.code==='custom')?.message??'请检查组合规则字段及数值范围。');
          }
          changes={strategy:{...(state?.ruleTemplate??state?.strategy),...spec},ruleCases,historyCases};
        }
        showDraft(await desk<Draft>(endpoint,'POST',{action:'propose',proposal:{base:state?.digest,reason,changes}}));
      });
    }}>
      {editRules&&<RevisionLimits text={ruleText} change={setRuleText} disabled={busy}/>}
      {editRules&&<CompositeFields key={'combined'+manual} template={state?.ruleTemplate??state?.strategy} text={ruleText} change={setRuleText} disabled={busy}/>}
      {editRules&&<MechanicalFields key={'mechanical'+manual} template={state?.ruleTemplate??state?.strategy} text={ruleText} change={setRuleText} disabled={busy}/>}
      {editRules&&<NativeParameterFields key={manual} template={state?.ruleTemplate??state?.strategy} text={ruleText} change={setRuleText} disabled={busy}/>}
      {editRules?<label>拟议交易规则<textarea value={ruleText} onChange={event=>{setManual(n=>n+1);setRuleText(event.target.value);}} required
        spellCheck={false} maxLength={100000} rows={10}/></label>:
        <label>拟议人格<textarea value={value} onChange={event=>setValue(event.target.value)} required maxLength={100000} rows={6}/></label>}
      <label>修改理由<input value={reason} onChange={event=>setReason(event.target.value)} required minLength={3} maxLength={2000}/></label>
      <div className="bot-info__actions">
        <button type="submit" disabled={busy||!state||(editRules?ruleText===currentRules:value.trim()===persona)}>生成提案</button>
        {templateRules!=='{}'&&<button type="button" disabled={busy} onClick={()=>{
          setRuleText(templateRules);
          setEditRules(!editRules);
        }}>{editRules?'编辑人格':'编辑交易规则'}</button>}
        <button type="button" disabled={busy} onClick={()=>setShow(false)}>收起</button>
      </div>
    </form>}
    {draft&&<>
      <dl>
        {draft.source&&<><dt>提案来源</dt><dd>{draft.source.kind==='market-update'?'市场策略升级 '+draft.source.release:draft.source.kind==='conversation'?'用户建议':draft.source.kind==='autonomous'?'自主研究第 '+draft.source.round+' 轮':
          `${draft.source.kind==='historical-study'?'历史研究':'本机模拟经营复盘'} · ${draft.source.from} 至 ${draft.source.through}`}</dd></>}
        <dt>修改理由</dt><dd>{draft.reason}</dd>
        <dt>当前人格</dt><dd><MarkdownDocument>{persona}</MarkdownDocument></dd>
        <dt>拟议人格</dt><dd><MarkdownDocument>{draft.package.persona}</MarkdownDocument></dd>
        {currentRules!==proposedRules&&<>
          <MechanicalChanges before={state?.strategy?.mechanical} after={draft.package.strategy?.mechanical}/>
          <dt>当前交易规则</dt><dd><pre>{currentRules}</pre></dd>
          <dt>拟议交易规则</dt><dd><pre>{proposedRules}</pre></dd>
        </>}
      </dl>
      {rulesChanged&&<form onSubmit={event=>{
        event.preventDefault();
        void run(async()=>setReplay(await desk<Replay>(endpoint,'POST',{action:'replay',id:draft.id,from,through})));
      }}>
        {draft.source&&'through' in draft.source&&<p>请选用 {draft.source.through} 之后的独立交易日验证规则。</p>}
        <label>回放起始日<input type="date" value={from} onChange={event=>{setFrom(event.target.value);setReplay(undefined);}} required/></label>
        <label>回放截止日<input type="date" value={through} onChange={event=>{setThrough(event.target.value);setReplay(undefined);}} required/></label>
        <button type="submit" disabled={busy||!from||!through||from>=through}>运行隔离回放</button>
      </form>}
      {replay&&<div aria-label="规则对照结果">
        <p>{replay.status==='partial'?'历史重算或原始证据不足，收益和准确率未核定。':'回放证据齐全。'}</p>
        <table><thead><tr><th>版本</th><th>已结算交易日</th><th>模拟买入</th><th>模拟卖出</th><th>费用（元）</th></tr></thead>
          <tbody>{([[replay.baseline,'当前规则'],[replay.proposal,'拟议规则']] as const).map(([result,label])=>result&&
            <tr key={label}><th scope="row">{label}</th><td>{result.settledDays}/{result.requestedDays}</td>
              <td>{result.trades.filter(row=>row.price!==null&&row.side==='买入').length}</td>
              <td>{result.trades.filter(row=>row.price!==null&&row.side==='卖出').length}</td>
              <td>{result.trades.reduce((fees,row)=>fees+(row.price===null?0:row.cost??0),0).toFixed(2)}</td></tr>)}</tbody>
        </table>
        {!replay.readyForApproval&&<>
          <p>{replay.approvalIssue??'结算、策略输入或盘口覆盖不足，暂不能批准启用。'}</p>
          {replay.baseline?.checks.map(row=>{
            const other=replay.proposal?.checks.find(check=>check.date===row.date);
            return row.valuationHash&&other?.valuationHash&&row.valuationHash!==other.valuationHash
              ?<p key={row.date}>{row.date} · 两版收盘估值来源不一致</p>:null;
          })}
          {([[replay.baseline,'当前规则'],[replay.proposal,'拟议规则']] as const).map(([result,label])=>{
            const missing=result?.checks.filter(row=>!row.priced||!row.strategyData||!row.decisionComplete)??[];
            const unquoted=result?.observations.filter(row=>row.unquoted>0)??[];
            const fixtures=result?.observations.filter(row=>row.origin==='fixture'&&row.planned!==0)??[];
            const supplied=result?.observations.filter(row=>row.origin==='supplied'&&!!row.planned)??[];
            const opening=result?.earningsChecks?.filter(row=>!row.decisionComplete)??[];
            return missing.length+unquoted.length+fixtures.length+supplied.length+opening.length>0&&<ul key={label}>
              {missing.map(row=><li key={row.date}>{label} · {row.date} · 结算、策略输入或决策待核</li>)}
              {unquoted.map(row=><li key={'缺盘口'+row.date}>{label} · {row.date} · {row.unquoted} 项委托缺盘口</li>)}
              {fixtures.map(row=><li key={'固定盘口'+row.date}>{label} · {row.date} · 使用固定测试盘口</li>)}
              {supplied.map(row=><li key={'外部盘口'+row.date}>{label} · {row.date} · 缺本机原始盘口档案</li>)}
              {opening.map(row=><li key={'盘前'+row.date}>{label} · {row.date} · {row.reason??'盘前决策未完成'}</li>)}
            </ul>;
          })}
        </>}
      </div>}
      <div className="bot-info__actions">
        {rulesChanged?<button type="button" disabled={busy||!!state?.scheduled||!replay?.readyForApproval}
          onClick={()=>void run(async()=>{
            if(!replay)return;
            await desk(endpoint,'POST',{action:'approve-rules',id:draft.id,receipt:replay.receipt});
            setState(await desk<History>(endpoint));
            showDraft(undefined);
            setMessage('已登记批准');
          })}>批准在下个周期生效</button>:<button type="button" disabled={busy||!!state?.scheduled} onClick={()=>void run(async()=>{
          await desk(endpoint,'POST',{action:'approve',id:draft.id});
          onChange(draft.package.persona);
          setValue(draft.package.persona);
          setDraft(undefined);
          setReason('');
          setState(await desk<History>(endpoint));
          setMessage('人格版本已生效');
        })}>批准生效</button>}
        <button type="button" disabled={busy} onClick={()=>showDraft(undefined)}>返回修改</button>
        {state?.scheduled?.id!==draft.id&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{
          await desk(endpoint,'POST',{action:'dismiss',id:draft.id});
          setState(await desk<History>(endpoint));
          showDraft(undefined);
          setMessage('提案已关闭');
        })}>关闭提案</button>}
      </div>
    </>}
    {!!state?.revisions.length&&!draft&&<div className="bot-info__actions">
      <label>恢复版本<select value={target} onChange={event=>setTarget(event.target.value)}>
        <option value="">初始版本</option>
        {state.revisions.slice(0,-1).reverse().map(row=><option key={row.id} value={row.id}>
          {row.effectiveDay??new Date(row.at).toLocaleString('zh-CN')}
        </option>)}
      </select></label>
      <button type="button" disabled={busy} onClick={()=>void run(async()=>{
        showDraft(await desk<Draft>(endpoint,'POST',{action:'rollback',target:target||null}));
      })}>生成恢复提案</button>
    </div>}
    {!draft&&!!state?.drafts?.length&&<details>
      <summary>待处理提案</summary>
      {state.drafts.map(row=><p key={row.id}><button type="button" disabled={busy}
        onClick={()=>void run(async()=>showDraft(await desk<Draft>(endpoint+'&proposal='+encodeURIComponent(row.id))))}>{row.reason}</button></p>)}
    </details>}
    <p role="status">{message}</p>
  </div>;
}
