import {useEffect,useState,useRef} from 'react';
import {appPath} from '../appPath';
import {receivePrompt as prompt,scheduledPrompt} from './receivePrompt';

import './HostDesk.css';

import {ModelsDesk} from './ModelsDesk';
import {desk} from './deskApi';
type Connection={id:string;name:string;detected:boolean;cli:boolean;last:null|{at:string;ok:boolean;detail:string}};
type Info={embedded?:boolean;lastCheck?:number|null;activity?:{waiting:boolean;queued:number;claimed:number};httpEnabled:boolean;httpGeneration?:string|null;httpReadOnly?:boolean;selected:string;linked:boolean;pull:boolean;hermesAssets?:{command:string;args:string[]};agents:Connection[];mcp:{command:string;args:string[]}};
export function hostConfig({selected,mcp,hermesAssets}:Pick<Info,'selected'|'mcp'|'hermesAssets'>){
  switch(selected){
    case 'opencode':
      return {mcp:{chivesmcp:{type:'local',command:[mcp.command,...mcp.args],enabled:true}}};
    case 'dsh':
      return [{insert:[{id:'chivesmcp-local',name:'@deepseek-ai/dsh-mcp-client',config:{
        serverName:'chivesmcp',transport:'stdio',...mcp,failOnStartupError:true,
      }}]}];
    case 'hermes':
      return {mcp_servers:{chives:mcp,...(hermesAssets?{chivesassets:hermesAssets}:{})}};
    default:
      return {mcpServers:{chivesmcp:mcp}};
  }
}

export function hostConfigText(info:Pick<Info,'selected'|'mcp'|'hermesAssets'>){
  if(info.selected==='hermes'){
    const entry=(name:string,value:Info['mcp'])=>[
      '  '+name+':',
      '    command: '+JSON.stringify(value.command),
      '    args: '+JSON.stringify(value.args),
    ];
    return ['mcp_servers:',...entry('chives',info.mcp),
      ...(info.hermesAssets?entry('chivesassets',info.hermesAssets):[])].join('\n');
  }
  if(info.selected!=='codex'&&info.selected!=='traecli')return JSON.stringify(hostConfig(info),null,2);
  const quote=(text:string)=>JSON.stringify(text).replace(/\u007f/g,'\\u007f');
  return ['[mcp_servers.chivesmcp]',
    'command = '+quote(info.mcp.command),
    'args = ['+info.mcp.args.map(quote).join(', ')+']'].join('\n');
}

export const verificationPrompt='请只调用本机 Chives 的 market_bars，参数为 {"code":"600519.SH","interval":"1d","adjust":"none","start":"2025-04-01","end":"2025-04-03","limit":3}。逐日列出日期和收盘价，注明实际调用的工具名。若工具不可用或查询失败，请说明原因并停止。不要改用联网搜索、终端或其他行情源，也不要领取工作台任务。';

export function queryConfig(info:Pick<Info,'selected'|'mcp'>){
  const {command,args}=info.mcp;
  const end=args.indexOf('--assist');
  return hostConfigText({selected:info.selected,mcp:{command,args:end<0?args:args.slice(0,end)}});
}

export function workBuddyRegistration(mcp:Info['mcp'],onlyQuery:boolean){
  const script=mcp.args[0]??'';
  const windows=/^(?:[a-z]:\\|\\\\)/i.test(script);
  const suffix=windows?'\\scripts\\chives_mcp.py':'/scripts/chives_mcp.py';
  if(!script.endsWith(suffix)||!mcp.command||/[\r\n\0]/.test(script+mcp.command))return null;
  const installer=script.slice(0,-suffix.length)+(windows?'\\':'/')+'install.py';
  const quote=(arg:string)=>"'"+arg.replaceAll("'",windows?"''":"'\"'\"'")+"'";
  return {shell:windows?'PowerShell':'终端',line:(windows?'& ':'')+quote(mcp.command)+' '+quote(installer)+
    ' register --agent workbuddy'+(onlyQuery?'':' --assist workbuddy')};
}

const registrationNotes={
  missing:'未发现用户级登记。若已在项目中配置，请直接在该项目中验证工具。',
  query:'用户级仅查询。需要接单时，请在原配置中核对并修改权限。',
  query_owned:'本安装器已登记仅查询。需要接单时可用下方命令变更权限。',
  assist:'用户级已允许接单。若要关闭接单，请在原配置中移除 --assist 和 workbuddy 两个参数并重启。',
  assist_owned:'本安装器已允许接单。勾选仅查询可查看关闭接单的命令。',
  different:'已有不同配置，请在 WorkBuddy 中核对原条目。不会覆盖原设置。',
  redirected:'配置位置已重定向，请在 WorkBuddy 中确认实际位置。',
  unreadable:'无法核对用户配置，请检查文件权限和 JSON 格式。',
};
function WorkBuddyCheck({registration,onlyQuery}:{registration:ReturnType<typeof workBuddyRegistration>;onlyQuery:boolean}){
  const [status,setStatus]=useState<keyof typeof registrationNotes>();
  const [checking,setChecking]=useState(false);
  async function check(){
    setChecking(true);setStatus(undefined);
    try{
      const r=await fetch(appPath('/api/chivesmcp/workbuddy-registration'),{cache:'no-store',headers:{'X-Chives-Connector':'local'}});
      if(!r.ok)throw Error();
      const data=await r.json();
      setStatus(Object.hasOwn(registrationNotes,data.status)?data.status:'unreadable');
    }catch{setStatus('unreadable');}
    finally{setChecking(false);}
  }
  const upgrade=status==='query_owned'&&!onlyQuery;
  const downgrade=status==='assist_owned'&&onlyQuery;
  return <>
    <button type="button" disabled={checking} onClick={()=>void check()}>{checking?'正在检查…':'检查 WorkBuddy 用户登记'}</button>
    {status&&<p role="status">{registrationNotes[status]} 只检查用户级登记，连接情况见上方任务状态。</p>}
    {registration&&(!status||status==='missing'||upgrade||downgrade)&&<>
      <p>关闭配置编辑器后，可在本机{registration.shell}执行下方命令{downgrade?'关闭本安装器登记的任务领取权限，保留查询':upgrade?'将本安装器登记的仅查询权限改为允许领取工作台任务':'登记到用户目录下的 .workbuddy/mcp.json'}。已有不同条目时会保留原设置。登记后重启 WorkBuddy，用下方验收提示词查询行情。</p>
      <pre>{registration.line+(upgrade||downgrade?' --update-owned':'')}</pre>
    </>}
  </>;
}

export function HostDesk({toolsOnly=false}:{toolsOnly?:boolean} = {}){
  const [notice,report]=useState('');
  const timer=useRef<number | undefined>(undefined);
  useEffect(()=>()=>window.clearTimeout(timer.current),[]);
  async function manage(action:'install'|'test'|'remove'){
    if(action==='install'&&!window.confirm('确认在 Chives 目录安装 DeepSeek Harness 并切换为当前宿主？将联网下载官方 npm 包，保留原 Agent。使用前需配置模型，调用可能产生费用。'))return;
    if(action==='remove'&&!window.confirm('卸载 Chives 独立宿主？将保留模型配置、用户数据和外部 Agent。'))return;
    window.clearTimeout(timer.current);
    waiting(true);fail('');
    report({install:'正在下载并校验独立宿主…',test:'正在检查程序入口、模型配置并发送一次简短对话…',remove:'正在卸载独立宿主并更新连接…'}[action]);
    try{
      await desk('embedded-host','POST',{action,confirmed:true});
      await load();
      window.dispatchEvent(new Event('chives-host-refresh'));
      report({install:'独立宿主已安装。',test:'测试通过，Chives 已通过独立宿主收到模型回复。',remove:'独立宿主已卸载。'}[action]);
    }catch(e){report((e as Error).message);}
    finally{waiting(false);timer.current=window.setTimeout(()=>report(''),3000);}
  }
  const [info,set]=useState<Info>(),[error,fail]=useState(''),[copied,copy]=useState(false);
  const [scheduledCopied,markScheduled]=useState(false);
  const [promptCopied,setPromptCopied]=useState(false);
  const [traeCli,setTraeCli]=useState(false);
  const [onlyQuery,setOnlyQuery]=useState(false);
  const [probeCopied,setProbeCopied]=useState(false);
  useEffect(()=>{markScheduled(false);setTraeCli(false);setOnlyQuery(false);copy(false);setProbeCopied(false);setPromptCopied(false);},[info?.selected,info?.pull]);

  const [busy,waiting]=useState(false);
  const [token,showToken]=useState('');
  const [headerCopied,markHeader]=useState(false);
  async function connector(enable:boolean,readOnly=false){
    if(!info)return;
    waiting(true);fail('');showToken('');markHeader(false);
    try{
      const r=await fetch(appPath('/api/chivesmcp/connector'),{method:'PUT',headers:{'Content-Type':'application/json','X-Chives-Connector':'local'},
        body:JSON.stringify({agent:info.selected,enable,readOnly})});
      if(!r.ok)throw Error('操作失败，请重新检测当前宿主。');
      const result=await r.json();
      showToken(result.token??'');
      set({...info,httpEnabled:enable,httpReadOnly:!!result.readOnly,httpGeneration:result.generation??null});
    }catch(e){fail((e as Error).message);}
    finally{waiting(false);}
  }
  async function load(id?:string){
    showToken('');markHeader(false);
    waiting(true);fail('');copy(false);setPromptCopied(false);
    try{
      const r=await fetch(appPath('/api/chivesmcp/agents'),id?{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({agent:id})}:{cache:'no-store'});
      if(!r.ok)throw Error('无法读取宿主设置，请检查本地服务。');
      set(await r.json());markStale(false);
    }catch(e){fail((e as Error).message);}
    finally{waiting(false);}
  }
  useEffect(()=>{void load();},[]);
  const [stale,markStale]=useState(false);
  useEffect(()=>{
    if(!info||busy)return;
    let cancelled=false,reading=false;
    const update=async()=>{
      if(reading||document.hidden)return;
      reading=true;
      try{
        const response=await fetch(appPath('/api/chivesmcp/agents'),{cache:'no-store'});
        if(!response.ok)throw Error();
        const current:Info=await response.json();
        if(cancelled)return;
        if(current.selected!==info.selected||current.httpGeneration!==info.httpGeneration||!current.httpEnabled||current.httpReadOnly!==info.httpReadOnly){showToken('');markHeader(false);}
        set(current);markStale(false);
      }catch{if(!cancelled)markStale(true);}
      finally{reading=false;}
    };
    const timer=window.setInterval(update,3000);
    document.addEventListener('visibilitychange',update);
    return ()=>{cancelled=true;window.clearInterval(timer);document.removeEventListener('visibilitychange',update);};
  },[info?.selected,info?.pull,info?.httpReadOnly,info?.httpGeneration,busy]);
  const selected=info?.agents.find(a=>a.id===info.selected);
  const profile=info?.selected==='trae'&&traeCli?{...info,selected:'traecli'}:info;
  const registration=info?.selected==='workbuddy'?workBuddyRegistration(info.mcp,onlyQuery):null;
  const config=profile?(onlyQuery?queryConfig(profile):hostConfigText(profile)):'';
  return <section className="host-desk">
    {error&&<p role="alert">{error}</p>}
    {!toolsOnly&&<>
    <div className="host-current">
      <div><small>当前宿主</small><h3>{selected?.name??'正在检查本机…'}</h3>
      <p>{selected?.last?selected.last.detail+' · '+new Date(selected.last.at).toLocaleString():selected?.detected?'已发现本机命令，尚未验证会话':'可在原 Agent 配置 MCP 工具。网页调用需宿主提供会话接口。'}</p></div>
      <button type="button" disabled={busy} onClick={()=>void load()}>重新检测</button>
    </div>
    {info?.pull&&<div className="host-activity" role="status">
      {stale?'连接状态暂时无法更新，请重新检测。':<>
        <strong>{info.activity?.waiting?'宿主正在等待网页提问':info.activity?.claimed?'宿主正在处理任务':info.linked?'宿主最近检查过任务，当前未在等待':'当前没有有效的接收连接'}</strong>
        <p>最近检查 {info.lastCheck?new Date(info.lastCheck).toLocaleString():'本次服务启动或切换后尚无记录'} · 超过两分钟未检查，新的模型请求将无法提交。</p>
        <p>待领取 {info.activity?.queued??0} 项 · 已领取 {info.activity?.claimed??0} 项</p>
        {!info.activity?.waiting&&<p>请在 {selected?.name} 中调用 chives_next_task 接收网页提问。{!info.linked&&info.agents.some(a=>a.detected)&&
          '也可在下方切换到已检测到的 '+info.agents.filter(a=>a.detected).map(a=>a.name).join('、')+'。'}</p>}
      </>}
    </div>}
    <h3>选择已有 Agent</h3>
    <p>登录和模型由原 Agent 管理。切换会取消待领取和已领取的网页任务，并撤销旧 HTTP 密钥。Bot 和模拟盘会保留。</p>
    <div className="host-grid">{info?.agents.map(a=><button type="button" key={a.id} className="host-option"
      aria-pressed={a.id===info.selected} disabled={busy} onClick={()=>void load(a.id)}>
      <strong>{a.name}</strong>
      <small>{a.last?.detail??(a.detected?'已检测到命令':a.cli?'未检测到命令':'手动接入 MCP')}</small>
    </button>)}</div>
    {info?.pull&&<details><summary>让 {selected?.name} 定时接收任务</summary>
      <p>先验证一次网页问答。仅当宿主支持定时调用 MCP 时，按任务时段在宿主中设置每分钟执行一次，禁止重叠。需要次日计划时，请覆盖收盘后的选股和补算时段。使用允许领取的连接。下方提示词本身不会创建计划。</p>
      <p>每次最多领取一项，可能是聊天或 Bot 任务。普通网页问题排队和答复各限两分钟。基金 Bot 盘后决策各批共用最多 120 秒，含等待领取时间。盘前决策最多 25 秒，每分钟检查可能错过，请在需要时保持接单。多项并发或耗时较长时可能超时。空检查也可能消耗宿主额度，不受 Bot 调用上限控制。停止接收请关闭宿主中的计划。</p>
      <p>{scheduledPrompt}</p>
      <button type="button" onClick={async()=>{
        try{await navigator.clipboard.writeText(scheduledPrompt);markScheduled(true);}
        catch{fail('无法访问剪贴板，请手动复制定时检查提示词。');}
      }}>{scheduledCopied?'已复制定时检查提示词':'复制定时检查提示词'}</button>
    </details>}
    {info&&<div>
      <h3>独立宿主</h3>
      <p>已有 Agent 可跳过安装。测试会调用一次配置的模型，可能消耗额度。</p>
      <div className="host-actions">
        <button disabled={busy||info.embedded} onClick={()=>void manage('install')}>安装独立宿主Agent</button>
        <button disabled={busy||!info.embedded} onClick={()=>void manage('test')}>测试独立宿主</button>
        <button disabled={busy||!info.embedded} onClick={()=>void manage('remove')}>卸载独立宿主</button>
      </div>
      {notice&&<p role="status">{notice}</p>}
    </div>}
    {info?.embedded&&info.selected==='dsh'&&<div><h3>模型设置</h3><ModelsDesk/></div>}

    </>}
    {toolsOnly&&<>
    <h3>给原 Agent 添加工具</h3>
    <p>把下面的配置添加到支持本机 MCP 的 Agent。保存后用一次行情查询确认。工具可用、网页对话、定时执行需要分别验证。</p>
    {info?.pull&&<p>{info.linked?'宿主最近已检查过任务。':'需要宿主主动领取任务。'}下面的配置允许所选 Agent 读取待答复的本机任务。只查行情和市场时，在下方展开本机 MCP 配置，勾选「仅查询」。若要接收网页问题，在原 Agent 调用 chives_next_task，领取后用 chives_answer 交回答复。只有宿主持续检查任务时，自动调用才可工作。</p>}
    {info&&<details key={info.selected}><summary>本机 HTTP 连接器 · {info.httpEnabled?'已启用':'未启用'}</summary>
      {info.selected==='doubao'&&<p>在豆包设置中打开「插件·技能·连接器」，点「添加」后选择「新建自定义连接器」。服务器名称填 Chives，传输类型选 HTTP。</p>}
      <p>仅供同一台电脑上的 {selected?.name} 使用。服务器 URL 为 <code>{window.location.origin}/mcp</code>。自定义请求头名称填 <code>Authorization</code>，值包含 Bearer 和后面的密钥。</p>
      {info.httpEnabled&&<strong>当前密钥权限 · {info.httpReadOnly?'仅查询':'查询和工作台任务'}</strong>}
      <p>仅查询密钥可查询行情和公开市场。{info.pull?'任务密钥还可领取、答复网页任务并使用任务授权工具。':''}重置或撤销密钥会结束 HTTP 已领取的任务，不会撤回已执行的操作。切换宿主也会让旧密钥失效。请勿发送给模型或贴到聊天中。</p>
      {token&&<><p>密钥仅本次显示。请直接复制到连接器的请求头值。</p>
        <button type="button" onClick={()=>navigator.clipboard.writeText('Bearer '+token).then(()=>markHeader(true)).catch(()=>fail('请展开下方内容手动复制。'))}>{headerCopied?'已复制请求头值':'复制请求头值'}</button>
        <details><summary>手动查看请求头值</summary><pre>Bearer {token}</pre></details></>}
      <button type="button" disabled={busy} onClick={()=>void connector(true,true)}>{info.httpEnabled?'重置为仅查询密钥':'生成仅查询密钥'}</button>
      {info.pull&&<button type="button" disabled={busy} onClick={()=>void connector(true)}>{info.httpEnabled?'重置为任务密钥':'生成任务密钥'}</button>}
      {info.httpEnabled&&<button type="button" disabled={busy} onClick={()=>void connector(false)}>撤销 HTTP 连接</button>}
    </details>}
    <details><summary>查看本机 MCP 配置</summary>
      {info?.selected==='workbuddy'&&<>
        <p>在 WorkBuddy 侧边栏打开「插件」，点右上角「MCP 服务器」→「配置 MCP」。只在当前项目使用时选项目级，所有项目共用时选用户级。已有 mcpServers 时只合并其中的 chivesmcp 条目。</p>
        <WorkBuddyCheck registration={registration} onlyQuery={onlyQuery}/>
      </>}
      {info?.selected==='hermes'&&<p>将下方条目合并到 Hermes 的 config.yaml。已有 mcp_servers 时只复制其下缩进的条目，保留其他服务。{info.hermesAssets?'chives 提供行情和市场查询，chivesassets 供已授权的工作台任务使用。':'当前为主动领取模式，需要宿主持续检查任务。'}</p>}
      {info?.selected==='trae'&&<>
        <label className="host-query-only"><input type="checkbox" checked={traeCli}
          onChange={event=>{setTraeCli(event.target.checked);copy(false);}}/>使用 TRAE CLI 的 TOML 配置</label>
        {traeCli&&<p>合并到用户目录的 .trae/traecli.toml，已有同名段时先核对。重启后用 traecli mcp get chivesmcp 检查路径。登录后再验证行情和工作台接单。</p>}
      </>}
      {info?.selected==='codex'&&<p>在 Codex 用户配置 config.toml 中合并下方内容。已有 [mcp_servers.chivesmcp] 时请核对原条目，避免重复。重新打开 Codex 后用 codex mcp get chivesmcp 核对路径，再查询行情。</p>}
      {info?.selected==='opencode'&&<p>将 chivesmcp 合并到 OpenCode 配置的 mcp 中，保留其他服务。重启后用 opencode mcp list 检查连接。</p>}
      {info?.selected==='dsh'&&<p>将下方内容另存为 chivesmcp.yml，在该目录运行 <code>dsh --profile headless --patch chivesmcp.yml --permission-mode read-only -</code>，从标准输入发送问题。仅本次调用加载，保留原有配置。</p>}
      {info?.selected==='claude'&&<p>将下方内容合并到可信项目的 .mcp.json，保留其他服务。重新打开 Claude Code，确认接入后用 claude mcp get chivesmcp 检查连接。</p>}
      {info&&(info.pull||info.hermesAssets)&&<>
        <label className="host-query-only"><input type="checkbox" checked={onlyQuery}
          onChange={event=>{setOnlyQuery(event.target.checked);copy(false);}}/>仅查询</label>
        <p>{onlyQuery?'此配置只提供行情和公开市场查询，不提供任务领取和岗位工具。':'当前配置包含工作台任务工具。'}此选项只改变下方待复制的配置，不会修改已连接的宿主或 HTTP 密钥权限。</p>
      </>}
      <pre>{config}</pre>
      <button type="button" onClick={()=>void navigator.clipboard.writeText(config).then(()=>copy(true)).catch(()=>fail('请手动复制配置。'))}>{copied?'已复制':'复制配置'}</button>
    </details>
    <details><summary>验证行情工具</summary>
      <p>将下方提示词发送到 {selected?.name??'原 Agent'}，核对工具调用记录和三个交易日的收盘价。该操作可能消耗宿主模型额度。</p>
      <p>{verificationPrompt}</p>
      <button type="button" onClick={async()=>{
        try{await navigator.clipboard.writeText(verificationPrompt);setProbeCopied(true);}
        catch{fail('无法访问剪贴板，请手动复制验收提示词。');}
      }}>{probeCopied?'已复制验收提示词':'复制验收提示词'}</button>
      <p>核对值为 4 月 1 日 1556.02、4 月 2 日 1549.02、4 月 3 日 1568.88。仅数字相同不能证明工具已连接。网页接收任务和定时执行需另行验证。</p>
    </details>
    {info?.pull&&<details><summary>接收一次网页提问</summary>
      <p>先在原 Agent 中发送下方提示词，再于 25 秒内回到总顾问提问。一次只接收一项任务，超时后可重新发送。</p>
      <p>{prompt}</p>
      <button type="button" onClick={async()=>{
        try{await navigator.clipboard.writeText(prompt);setPromptCopied(true);}
        catch{fail('无法访问剪贴板，请手动复制提示词。');}
      }}>{promptCopied?'已复制提示词':'复制接收提示词'}</button>
    </details>}
    </>}
  </section>
}
