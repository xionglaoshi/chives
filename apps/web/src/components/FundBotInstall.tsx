import {BotHostStatus} from './HostNotice';
import { useState } from 'react';
import { fundCreationLimits } from '@chives/server/protocol';
import { desk } from './deskApi';
import { saveBlob } from './userLibraryModel';

type InstallRequest={requestId:string;package:unknown;name?:string};
type Preview={id:string;name:string;fullId:string|null;strategyTitle:string;existing:boolean;
  ruleCases?:{kind:string;passed:boolean}[]};

function readInstallRequest(value:unknown):InstallRequest {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('请选择基金 Bot 创建请求或策略包。');
  if('requestId' in value){
    const name='name' in value?value.name:undefined;
    if(typeof value.requestId!=='string'||!('package' in value)||
      Object.keys(value).some(key=>!['requestId','name','package'].includes(key))||
      name!==undefined&&typeof name!=='string')throw Error('创建请求必须包含请求编号和基金 Bot 包。');
    return {requestId:value.requestId,package:value.package,...(typeof name==='string'?{name}:{})};
  }
  if('lineage' in value)throw Error('这是已导出的 Bot 资料包。来自 Bot 市场的版本请从市场领用，个人新建请使用创建范本。');
  return {requestId:crypto.randomUUID(),package:value};
}

export function FundBotInstall(){
  const [request,setRequest]=useState<InstallRequest>();
  const [preview,setPreview]=useState<Preview>();
  const [installed,setInstalled]=useState<string>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);

  async function run(operation:()=>Promise<void>){
    setBusy(true);
    setError('');
    try{await operation();}
    catch(reason){setError(reason instanceof Error?reason.message:'暂时无法处理创建请求。');}
    finally{setBusy(false);}
  }

  return <section className="strategy-tile fund-bot-install" aria-label="导入策略包">
    <BotHostStatus/>
    <p>创建后默认开启自动运行，受全部 Bot 的设置限制，使用模型时会消耗你的 Agent 额度。完整策略、调研股票、模型与模拟仓记录将公开，其他用户可克隆。请勿填写私人资料或凭证。</p>
    <p>请在 strategy.execution 中明确 maxSinglePct（单票 %）、maxTotalPct（总仓 %）和 maxPositions（持股数）。新建包使用格式 {fundCreationLimits.packageFormat}。单一策略详解至少 {fundCreationLimits.guideHan.single} 个汉字，复合策略至少 {fundCreationLimits.guideHan.composite} 个汉字。</p>
    <div className="strategy-actions">
      {(['single','composite'] as const).map(kind=><button key={kind} type="button" disabled={busy}
        onClick={()=>void run(async()=>{
          const data=await desk<unknown>('fund-bot-install-template?kind='+kind);
          const file:InstallRequest={requestId:crypto.randomUUID(),package:data};
          saveBlob(new Blob([JSON.stringify(file,null,2)+'\n'],{type:'application/json'}),'chives-'+kind+'-fund.json');
        })}>下载{kind==='single'?'单策略':'复合策略'}范本</button>)}
    </div>
    <label>选择本机基金 Bot 包（JSON）<input type="file" accept=".json,application/json" disabled={busy}
      onChange={event=>{
        const file=event.currentTarget.files?.[0];
        setRequest(undefined);
        setPreview(undefined);
        setInstalled(undefined);
        setError('');
        if(!file)return;
        void run(async()=>{
          if(file.size>fundCreationLimits.packageRequestBytes)throw Error('基金 Bot 包不能超过 12 MB。');
          let pkg:unknown;
          try{pkg=JSON.parse(await file.text());}
          catch{throw Error('请选择有效的 JSON 文件。');}
          setRequest(readInstallRequest(pkg));
        });
      }}/></label>
    {request&&!installed&&<label>自定义中文名（选填，3～10 个汉字）<input type="text" value={request.name??''} disabled={busy||preview?.existing}
      onChange={event=>{
        const name=event.currentTarget.value;
        setRequest(name?{...request,name}:{requestId:request.requestId,package:request.package});
        setPreview(undefined);
        setError('');
      }}/></label>}
    <div className="strategy-actions">
      <button type="button" hidden={!!preview||!request} disabled={!request||busy||!!installed||!!request.name&&!/^\p{Script=Han}{3,10}$/u.test(request.name.trim().normalize())} onClick={()=>void run(async()=>{
        setPreview(undefined);
        setPreview(await desk<Preview>('fund-bot-install-preview','POST',request));
      })}>预检</button>
      {preview&&!installed&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{
        const result=await desk<{id:string}>('fund-bot-install','POST',request);
        setInstalled(result.id);
      })}>{preview.existing?'恢复激活':'创建并公开'}</button>}
      <button type="button" disabled={busy} onClick={()=>{
        setRequest(undefined);setPreview(undefined);setInstalled(undefined);setError('');
      }}>清空选择</button>
    </div>
    {preview&&<p>{preview.name} · {preview.fullId??preview.id} · {preview.strategyTitle}</p>}
    {preview?.ruleCases&&<p role="status">{preview.ruleCases.length} 项策略案例通过。</p>}
    {error&&<p role="alert">{error}</p>}
    {installed&&<p role="status">已激活。 <a href={'#/bot/'+encodeURIComponent(installed)}>打开工作台</a></p>}
  </section>;
}
