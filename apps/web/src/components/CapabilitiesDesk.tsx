import {useEffect,useState} from 'react';
import {desk} from './deskApi';
import {routeHash} from '../utils/routes';
import {capabilityName} from './capabilityNames';
import './CapabilitiesDesk.css';

export type McpConnection={id:string;name:string;source:string;provider?:string;marketAccess?:boolean;transport:string;tools:string[];enabled:boolean;revision:string};
type Template={id:string;name:string;description:string;hint:string;docs:string};
type Directory={directory:Record<string,string[]>;disabled:string[];connections:McpConnection[];templates:Template[]};
type Editor={source:string;entry?:McpConnection};
const example=JSON.stringify({mcpServers:{research:{url:'https://example.com/mcp',headers:{Authorization:'Bearer YOUR_KEY'}}}},null,2);

const groups = [
  ['skills', '技能'],
  ['tools', '工具'],
  ['mcp', 'MCP 服务'],
  ['databases', '数据库'],
  ['strategies', '策略'],
  ['sources', '数据源'],
] as const;

function CapabilitySwitch({name, enabled, disabled, onChange}: {
  name: string;
  enabled: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return <input type="checkbox" role="switch" aria-label={'启用 ' + name}
    checked={enabled} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)}/>;
}

function configFromJson(text:string,name:string){
  let value;
  try{value=JSON.parse(text);}catch{throw Error('配置需要使用有效的 JSON。');}
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('请输入 MCP 服务配置对象。');
  if('mcpServers' in value){
    if(!value.mcpServers||typeof value.mcpServers!=='object'||Array.isArray(value.mcpServers)||Object.keys(value.mcpServers).length!==1)
      throw Error('每次请选择一个 MCP 服务添加。');
    const [key,spec]=Object.entries(value.mcpServers)[0]!;
    return {name:name.trim()||key,spec};
  }
  return {name:name.trim(),spec:value};
}
export function CapabilitiesDesk({manual, connection, onSaved}:{manual?:(saved:boolean)=>void;connection?:McpConnection;onSaved?:()=>void}){
  const [data,setData]=useState<Directory>(),[editor,edit]=useState<Editor|undefined>(manual?(connection?{source:connection.source,entry:connection}:{source:'custom'}):undefined);
  const [name,setName]=useState(connection?.name??''),[json,setJson]=useState(''),[key,setKey]=useState(''),[url,setUrl]=useState('');
  const [mode,setMode]=useState(connection?.transport==='stdio'||connection?.transport==='SSE'?'json':'http'),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const reload=async()=>setData(await desk<Directory>('capabilities'));
  useEffect(()=>{void reload().catch(e=>setMessage(e.message));},[]);
  function close(saved=false){manual?.(saved);edit(undefined);setJson('');setKey('');setUrl('');}
  useEffect(()=>{
    if(!editor)return;
    function escape(e:KeyboardEvent){if(e.key==='Escape'&&!busy)close();}
    window.addEventListener('keydown',escape);return ()=>window.removeEventListener('keydown',escape);
  },[editor,busy]);
  async function perform(action:string,entry=editor?.entry){
    setBusy(true);setMessage('');
    try{
      const body:Record<string,unknown>={action,...(manual?{marketAccess:true}:{})};
      if(entry)Object.assign(body,{id:entry.id,revision:entry.revision});
      if(['add','replace','probe'].includes(action)&&editor){
        body.source=editor.source;
        if(editor.source!=='custom')body.key=key;
        else if(mode==='json')Object.assign(body,configFromJson(json,name));
        else Object.assign(body,{name,spec:{url,headers:key?{Authorization:'Bearer '+key}:{}}});
      }
      const result=await desk<{tools?:string[]}>('capabilities','POST',body);
      if(action!=='probe'){onSaved?.();close(true);}
      if(action==='probe')setMessage('连接成功，发现 '+result.tools!.length+' 个工具。'+result.tools!.slice(0,8).join('、'));
    }catch(e){setMessage(e instanceof Error?e.message:'操作失败');}finally{setBusy(false);}
  }
  async function setGlobal(group: string, id: string, enabled: boolean) {
    setBusy(true);
    setMessage('');
    try {
      const connection = data?.connections.find(entry => entry.id === id);
      await desk('capabilities', 'POST', connection
        ? {action: 'toggle', id, revision: connection.revision, enabled}
        : {action: 'set-global', group, id, enabled});
      onSaved?.();
      await reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败');
      await reload().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  function displayName(group: string, id: string) {
    const groupLabel = groups.find(([key]) => key === group)?.[1] ?? '能力';
    const connection = data?.connections.find(entry => entry.id === id);
    const configured = connection?.name;
    const hasChineseName = configured && /[\u3400-\u9fff]/u.test(configured);
    const name = capabilityName(connection?.provider ?? connection?.source ?? id,
      hasChineseName ? configured : groupLabel);
    return name + '（' + (configured && !hasChineseName ? configured : id) + '）';
  }

  const visibleGroups = groups.map(([group, label]) => {
    const ids = data?.directory[group] ?? [];
    const matches = ids.filter(id => !query || label.toLowerCase().includes(query) ||
      displayName(group, id).toLowerCase().includes(query));
    return {group, label, matches};
  }).filter(({matches}) => !query || matches.length > 0);

  function isEnabled(group: string, id: string) {
    return data?.connections.find(entry => entry.id === id)?.enabled ??
      !data?.disabled.includes(group + '/' + id);
  }

  function capabilityRows(group: string, ids: string[]) {
    return ids.map(id => <div className="mcp-capability-row" key={id}>
      <span>{displayName(group, id)}</span>
      <CapabilitySwitch name={displayName(group, id)} enabled={isEnabled(group, id)}
        disabled={busy} onChange={enabled => void setGlobal(group, id, enabled)}/>
    </div>);
  }

  const preset=data?.templates.find(t=>t.id===editor?.source);
  const status=message&&<p role="status" className="mcp-status">{message}</p>;
  const modal=editor&&<div className="desk-modal-layer"><section className="desk-modal" role="dialog" aria-modal="true" aria-labelledby="mcp-title">
      <button className="desk-close" aria-label="关闭" disabled={busy} onClick={()=>{close();setMessage('');}}>×</button>
      <h2 id="mcp-title">{preset?preset.name:editor.entry?'编辑 MCP 配置':'手动添加 MCP'}</h2>
      <form onSubmit={e=>{e.preventDefault();void perform(editor.entry?'replace':'add');}}>
          {!editor.entry && !!data?.templates.length && <label>服务类型
            <select value={editor.source} onChange={e=>{edit({source:e.target.value});setKey('');setMessage('');}}>
              <option value="custom">自定义 MCP</option>
              {data.templates.map(template=><option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
          </label>}
          {preset?<><p>{preset.hint}</p><label>API Key<input autoFocus type="password" required autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)}/></label></>:
            <><label>接入方式<select value={mode} onChange={e=>setMode(e.target.value)}><option value="http">远程 HTTP 服务</option><option value="json">导入配置 JSON</option></select></label>
            <label>服务名称<input required={mode==='http'} value={name} placeholder={mode==='json'?'可沿用配置中的服务名':'显示在数据市场和能力管理'} onChange={e=>setName(e.target.value)}/></label>
            {mode==='http'?<><label>服务地址<input required type="url" placeholder="https://…/mcp" value={url} onChange={e=>setUrl(e.target.value)}/></label>
            <label>Bearer Token（可选）<input type="password" autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)}/></label></>:
            <><label>MCP 配置<textarea required rows={9} spellCheck={false} placeholder={example} value={json} onChange={e=>setJson(e.target.value)}/></label>
            <p>支持 HTTP、SSE 和 stdio。stdio 会在本机运行指定的程序，请核对命令和来源。</p></>}
            {editor.entry&&<p>请重新填写完整配置，已有凭证不会回显。</p>}</>}
          <div className="mcp-actions">{!editor.entry&&<button disabled={busy} type="button" onClick={()=>void perform('probe')}>测试连接</button>}<button className="desk-primary" disabled={busy}>{busy?'连接中…':'验证并保存'}</button></div>
        </form>{status}</section></div>;
  if(manual)return <div className="mcp-desk">{modal}</div>;
  return <div className="mcp-desk">
    <div className="mcp-toolbar">
      <strong>全员共享</strong>
      <a className="desk-download-link desk-primary" href={routeHash({name:'workspace',tool:'data'})}>添加第三方数据源</a>
    </div>
    {!editor && status}
    {data?.directory && <section className="mcp-shared">
      <div className="mcp-shared-header">
        <p>已启用的能力对所有岗位生效。调用仍受连接状态、数据权限和任务授权限制。</p>
        <input type="search" aria-label="搜索共享能力" placeholder="搜索共享能力"
          value={search} onChange={event => setSearch(event.currentTarget.value)}/>
      </div>
      <div className="mcp-capability-groups">
        {visibleGroups.map(({group, label, matches}) => {
          const enabled = matches.filter(id => isEnabled(group, id)).length;
          return <details className="mcp-capability-group" key={group + (query ? '-search' : '')}
            open={query ? true : undefined}>
            <summary>
              <strong>{label}</strong>
              <span className="mcp-group-count">{enabled}/{matches.length} 已开启</span>
            </summary>
            {matches.length ? capabilityRows(group, matches) : <p className="mcp-group-empty">暂无可管理项目</p>}
          </details>;
        })}
        {query && !visibleGroups.length &&
          <p className="mcp-empty">未找到匹配的能力</p>}
      </div>
    </section>}

    {!data&&!message&&<p>正在读取服务…</p>}

  </div>;
}
