import {useState} from 'react';
import {desk} from './deskApi';

type ExportPreview={digest:string;contents:unknown};

export function FundExportPanel({botId}:{botId:string}){
  const [preview,setPreview]=useState<ExportPreview>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const query='?botId='+encodeURIComponent(botId);

  async function run(operation:()=>Promise<void>){
    setBusy(true);
    setError('');
    try{await operation();}
    catch(error){setError(error instanceof Error?error.message:'无法导出 Bot');}
    finally{setBusy(false);}
  }

  async function download(digest:string){
    setPreview(undefined);
    const data=await desk<unknown>('fund-bot-export'+query+'&digest='+encodeURIComponent(digest));
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;
    link.download=botId+'.chives-bot.json';
    link.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1_000);
  }

  return <section aria-label="Bot 导出" className="bot-info__revisions">
    {!preview?<button type="button" className="bot-info__tasks" disabled={busy}
      onClick={()=>void run(async()=>setPreview(await desk<ExportPreview>('fund-bot-export-preview'+query)))}>预览导出</button>:
      <>
        <p>请核对即将导出的资料、策略和来源。简介视频在预览中显示格式和大小。</p>
        <pre className="bot-info__export-preview" tabIndex={0} aria-label="导出内容">{JSON.stringify(preview.contents,null,2)}</pre>
        <div className="bot-info__actions">
          <button type="button" className="bot-info__tasks" disabled={busy} onClick={()=>void run(()=>download(preview.digest))}>下载 Bot 资料包</button>
          <button type="button" className="bot-info__tasks" onClick={()=>setPreview(undefined)}>收起预览</button>
        </div>
      </>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
