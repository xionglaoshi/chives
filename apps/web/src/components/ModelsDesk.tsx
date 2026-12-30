import {modelAccountText,modelBilling} from './modelAccount';
import type {ModelAccount} from '@chives/server/protocol';
import './KernelSettings.css';
import {effortNames} from "./modelTuning";
import {useState,useEffect} from 'react';
import {readModelFile,type ImportedModel} from './importModel';
import {desk} from './deskApi';
import type {ModelTuning,ModelCapabilities,ReasoningEffort} from '@chives/server/protocol';
import {compareModelVendors,modelBrand,modelLogo,modelPresetGroups,modelProtocolNames,type ModelPreset} from './modelPresets';
import {modelLoginResult,openOpenRouterLogin} from './modelLogin';
import './ModelsDesk.css';
type Config=ModelTuning&{baseURL:string;model:string;displayName:string;website?:string;notes?:string;api:string;deepseekThinking:boolean;contextWindow?:number;maxTokens?:number};
type Entry=Config&{id:string;active:boolean;keyConfigured:boolean};
const blank:Config={baseURL:'',model:'',displayName:'',api:'',deepseekThinking:false};
const blankRam={accessKeyId:'',accessKeySecret:'',securityToken:''};
const aliyunRamDocs='https://help.aliyun.com/zh/user-center/developer-reference/api-bssopenapi-2017-12-14-queryaccountbalance';
function hasAliyunBilling(baseURL:string){
 return /^https:\/\/(?:coding(?:-intl)?\.dashscope|dashscope(?:-intl)?)\.aliyuncs\.com$/.test(URL.parse(baseURL)?.origin??'');
}
function without<T extends object,K extends keyof T>(value:T,...keys:K[]):Omit<T,K>{
 const next={...value};
 for(const key of keys)delete next[key];
 return next;
}
function tuningOf(c:ModelTuning):ModelTuning {
 return {...(c.reasoningEffort?{reasoningEffort:c.reasoningEffort}:{}),...(c.fastMode?{fastMode:true}:{})};
}
function ModelLogo({id}:{id:string}){
 const [failed,fail]=useState(false);
 return <span className="model-logo" aria-hidden="true">{failed||!modelLogo(id)?id.slice(0,2).toUpperCase():<img alt="" src={modelLogo(id)} onError={()=>fail(true)}/>}</span>;
}
function ProviderCard({brand,name,detail,onClick,disabled}:{brand:string;name:string;detail?:string;onClick:()=>void;disabled?:boolean}){
 return <button type="button" className="model-provider-card" disabled={disabled} onClick={onClick}>
  <ModelLogo id={brand}/><span><strong>{name}</strong>{detail&&<small>{detail}</small>}</span>
 </button>;
}
export function ModelsDesk({initialize=false,onInitialized,onSaved}:{initialize?:boolean;onInitialized?:(()=>void)|undefined;onSaved?:()=>void}={}){
 const [entries,set]=useState<Entry[]>([]),[mode,show]=useState(''),[id,sel]=useState(''),[config,edit]=useState<Config>(blank),[key,setKey]=useState(''),[msg,note]=useState(''),[busy,wait]=useState(false),[models,list]=useState<string[]>([]);
 const [ram,setRam]=useState(blankRam);
 const [ramOpen,setRamOpen]=useState(false);
 const clearRam=()=>{setRam(blankRam);setRamOpen(false);};
 const ramValues={accessKeyId:ram.accessKeyId.trim(),accessKeySecret:ram.accessKeySecret.trim(),securityToken:ram.securityToken.trim()};
 const ramFilled=Object.values(ramValues).some(Boolean);
 const ramReady=!!ramValues.accessKeyId&&!!ramValues.accessKeySecret;
 const ramPayload={accessKeyId:ramValues.accessKeyId,accessKeySecret:ramValues.accessKeySecret,
  ...(ramValues.securityToken?{securityToken:ramValues.securityToken}:{})};
 const showRam=hasAliyunBilling(config.baseURL);
 const ramFields=<div className="model-ram-fields">
  <p>填入有余额查询权限的 RAM 凭证。留空仍可使用模型，余额查询需要此凭证。<a href={aliyunRamDocs} target="_blank" rel="noreferrer"> 阿里云授权说明 ↗</a></p>
  {([['accessKeyId','AccessKey ID'],['accessKeySecret','AccessKey Secret'],['securityToken','SecurityToken（仅临时凭证）']] as const).map(([field,label])=>
   <label key={field}>{label}<input type="password" autoComplete="new-password" disabled={busy} maxLength={8192}
    required={ramFilled&&field!=='securityToken'} value={ram[field]} onChange={e=>setRam({...ram,[field]:e.target.value})}/></label>)}
 </div>;
 const optionalRam=showRam&&<div className="model-ram">
  <button type="button" disabled={busy} aria-expanded={ramOpen} onClick={()=>ramOpen?clearRam():setRamOpen(true)}> {ramOpen?'收起 RAM 信息':'添加 RAM 信息（可选）'}</button>
  {ramOpen&&ramFields}
 </div>;
 const [query,setQuery]=useState('');
 const [openFamily,setOpenFamily]=useState('');
 const groups=modelPresetGroups(query);
 const [preset,setPreset]=useState<ModelPreset|null>(null);
 useEffect(()=>{if(initialize){edit(blank);sel('');setKey('');show('');}},[initialize]);
 useEffect(()=>{
  const result=sessionStorage.getItem(modelLoginResult);
  if(result){note(result);sessionStorage.removeItem(modelLoginResult);}
 },[]);
 const [capabilities,setCapabilities]=useState<Record<string,ModelCapabilities>>({});
 function changeModel(patch:Partial<Config>){
   edit(previous=>({...without(previous,'reasoningEffort','fastMode'),...patch}));
 }
 const caps:ModelCapabilities = config.api==='openai-codex-subscription'
   ? capabilities[config.model]??{efforts:[],fast:false}
   : {efforts:config.deepseekThinking && config.api==='openai-completions'?['high','max']:[],fast:false};
 const presetChoices=models.length?models:preset?.models??(preset?[preset.model]:[]);
 async function saveModelPreference(next:Config, kind:'tune'|'model'|'thinking'){
  const existing=entries.find(entry=>entry.id===id);
  if(!existing || config.api!==existing.api || config.baseURL!==existing.baseURL || config.model!==existing.model){
    edit(next);
    return;
  }
  wait(true);note('');
  try {
    const entryId=existing.id;
    const saved=without(existing,'id','active','keyConfigured','reasoningEffort','fastMode');
    const body=kind==='tune'
      ? {action:'tune',id:entryId,reasoningEffort:next.reasoningEffort,fastMode:next.fastMode}
      : {action:'save',id:entryId,config:kind==='model'?{...saved,model:next.model}:{
          ...saved,deepseekThinking:next.deepseekThinking,...tuningOf(next)
        }};
    const updated=await desk<Entry[]>('models','POST',body);
    set(updated);
    edit(next);
    onSaved?.();
  } catch(error){note(error instanceof Error?error.message:String(error));}
  finally{wait(false);}
 }
 const controls=<div className="desk-fields model-tuning">
  {caps.efforts.length>0&&<label>思考强度<select aria-label="思考强度" disabled={busy} value={config.reasoningEffort??''} onChange={e=>{
    const rest=without(config,'reasoningEffort');
    void saveModelPreference(e.target.value?{...rest,reasoningEffort:e.target.value as ReasoningEffort}:rest,'tune');
  }}><option value="">跟随模型</option>{caps.efforts.map(level=><option key={level} value={level}>{effortNames[level]}（{level}）</option>)}</select></label>}
  {caps.fast&&<label>处理速度<select aria-label="处理速度" disabled={busy} aria-describedby="fast-mode-usage" value={config.fastMode?'fast':'standard'} onChange={e=>void saveModelPreference({...config,fastMode:e.target.value==='fast'},'tune')}>
   <option value="standard">标准</option><option value="fast">快速（优先处理）</option></select><small id="fast-mode-usage">快速模式可能消耗更多订阅额度。</small></label>}
 </div>;
 const [loaded,setLoaded]=useState(false);
 const [accounts,setAccounts]=useState<Record<string,ModelAccount>>({});
 const [accountRequestFailed,setAccountRequestFailed]=useState(false);
 useEffect(()=>{
  if(!loaded)return;
  let live=true;
  let timer:number|undefined;
  async function refresh(){
   try{
    const result=await desk<Record<string,ModelAccount>>('model-accounts');
    if(live){setAccounts(result);setAccountRequestFailed(false);}
   }catch{if(live)setAccountRequestFailed(true);}
   finally{if(live)timer=window.setTimeout(()=>void refresh(),60*60_000);}
  }
  void refresh();
  return ()=>{live=false;window.clearTimeout(timer);};
 },[entries,loaded]);
 async function load(){
   set(await desk<Entry[]>('models'));
   setLoaded(true);
 }
 useEffect(()=>{void load().catch(e=>note(e.message));},[]);
 async function saveRam(){
  if(!ramReady)return;
  wait(true);note('');
  try{
   await desk('aliyun-billing','POST',{id,credential:ramPayload});
   await load();clearRam();show('');note('RAM 信息已保存，正在查询余额。');
  }catch(e){note(String(e));}finally{wait(false);}
 }
 async function act(action:string,target=id){wait(true);note('');try{const r=await desk<{models?:string[];message?:string}>('models','POST',{action,id:target,config,key,...(showRam&&ramOpen&&ramReady&&['verify-save','initialize-save'].includes(action)?{aliyunBilling:ramPayload}:{}),...(mode==='initialize'||mode==='preset'?{manualModel:config.model}:{})});
 if(action==='discover'){
  const available=[...new Set(r.models??[])];
  list(available);
  if(mode==='preset'&&available.length&&!available.includes(config.model))changeModel({model:'',displayName:preset?.name??''});
  note(available.length?'已拉取 '+available.length+' 个模型':'供应商未返回模型，可使用预设或手动填写模型 ID。');
 }
 else if(action==='probe')note(r.message||'连接成功');else{if(action!=='delete')onSaved?.();await load();show('');setKey('');clearRam();if(initialize&&(action==='initialize-save'||action==='save'))onInitialized?.();note(action==='delete'?'模型已删除':'模型配置已更新');}}catch(e){note(String(e));}finally{wait(false);}}
 function choosePreset(p:ModelPreset){
  clearRam();setPreset(p);sel('');setKey('');note('');list([]);
  edit({...blank,displayName:p.name+' · '+p.label,model:p.model,api:p.api,baseURL:p.baseURL,deepseekThinking:p.deepseekThinking});
  show('preset');
 }
 async function loginOpenRouter(){
  wait(true);note('');
  try{await openOpenRouterLogin();}catch(e){note(String(e));wait(false);}
 }
 function start(e?:Entry,next=''){clearRam();sel(e?.id??'');edit(e?{...tuningOf(e),model:e.model,api:e.api,baseURL:e.baseURL,displayName:e.displayName??'',...(e.website?{website:e.website}:{}),...(e.notes?{notes:e.notes}:{}),deepseekThinking:e.deepseekThinking,...(e.contextWindow?{contextWindow:e.contextWindow}:{}),...(e.maxTokens?{maxTokens:e.maxTokens}:{})}:blank);setKey('');list([]);note('');show(e?(e.api==='openai-codex-subscription'?'auth':'manual'):next);}
 const txt=(k:'model'|'baseURL'|'displayName'|'website'|'notes',label:string,example:string,required=false)=><label>{label}<input required={required}
  type={k==='website'||k==='baseURL'?'url':'text'} value={config[k]??''} placeholder={example}
  onChange={e=>{if(k==='baseURL'){clearRam();changeModel({baseURL:e.target.value});list([]);}else if(k==='model'){changeModel({model:e.target.value});}else edit({...config,[k]:e.target.value});}}/></label>;
 const countField=(k:'contextWindow'|'maxTokens',label:string,example:string)=><label>{label}<input type="number" min={1}
  value={config[k]??''} placeholder={example} onChange={e=>{
   const rest=without(config,k);
   edit(e.target.value?{...rest,[k]:Number(e.target.value)}:rest);
  }}/></label>;
 const protocol=<label>API 协议<select required value={config.api} onChange={e=>{changeModel({api:e.target.value});list([]);}}>
  <option value="">请选择（DeepSeek 使用 Chat Completions）</option>
  <option value="openai-completions">OpenAI Chat Completions</option>
  <option value="openai-responses">OpenAI Responses</option>
  <option value="anthropic-messages">Anthropic Messages</option>
 </select></label>;
 const [imports,setImports]=useState<ImportedModel[]>([]);
 function useImport(item:ImportedModel){edit({...blank,baseURL:item.baseURL,model:item.model,api:item.api,displayName:item.displayName});setKey(item.apiKey);setImports([]);show(initialize?'initialize':'manual');note('请核对地址，拉取模型后验证并保存');}
 async function importJson(file?:File){if(!file)return;try{if(file.size>256000)throw Error();const values=readModelFile(await file.text());if(values.length===1)useImport(values[0]!);else setImports(values);}catch{note('文件中没有可识别的供应商 API Key 或模型配置');}}
 useEffect(()=>{if(!mode)return;function close(e:KeyboardEvent){if(e.key==='Escape'&&!busy){show('');setKey('');clearRam();setImports([]);}}window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close);},[mode,busy]);
 const [device,setDevice]=useState<{state:string;url:string;code:string;interval:number}|null>(null);
 const [deviceProvider,setDeviceProvider]=useState('');
 async function startDevice(provider:string,name:string){
  start(undefined,'device');setDeviceProvider(name);setDevice(null);wait(true);
  try{setDevice(await desk('models','POST',{action:'device-login',provider}));}
  catch(error){note(String(error));}finally{wait(false);}
 }
 useEffect(()=>{
  if(mode!=='device'||!device)return;
  let active=true;
  let timer:ReturnType<typeof setTimeout>;
  async function poll(){
   try{
    const result=await desk<{connected:boolean}>('models','POST',{action:'device-poll',state:device?.state});
    if(!active)return;
    if(result.connected){
     await load();if(!active)return;
     show('');note('模型已连接。');if(initialize)onInitialized?.();
    }else timer=setTimeout(()=>void poll(),device!.interval);
   }catch(error){if(active)note(String(error));}
  }
  timer=setTimeout(()=>void poll(),device.interval);
  return ()=>{active=false;clearTimeout(timer);void desk('models','POST',{action:'device-cancel',state:device.state}).catch(()=>{});};
 },[mode,device]);
 const [grant,setGrant]=useState<{url:string;code:string}|null>(null),[authorized,setAuthorized]=useState(false);
 useEffect(()=>{
  if(mode!=='auth'){setGrant(null);setAuthorized(false);return;}
  let live=true;
  async function status(){
   try{
    const r=await desk<{authorized:boolean;models:string[];capabilities:Record<string,ModelCapabilities>;failed:boolean}>('models','POST',{action:'subscription-status'});
    if(!live)return;setAuthorized(r.authorized);list(r.models);setCapabilities(r.capabilities);
    if(r.authorized){
     setGrant(null);edit(c=>({...blank,...(c.api==='openai-codex-subscription'&&r.models.includes(c.model)?tuningOf(c):{}),api:'openai-codex-subscription',baseURL:'https://chatgpt.com/backend-api',
      model:r.models.includes(c.model)?c.model:r.models[0]??'',displayName:'OpenAI · Codex 订阅',deepseekThinking:false}));
    }else if(r.failed){setGrant(null);note('授权已结束，可以重新登录。');}
   }catch{if(live)note('无法读取 Codex 授权状态，请检查本地内核。');}
  }
  void status();const timer=grant?window.setInterval(()=>void status(),2500):undefined;
  return ()=>{live=false;clearInterval(timer);};
 },[mode,grant]);
 async function login(device=false){
  wait(true);note('');try{
   if(grant)await desk('models','POST',{action:'subscription-cancel'});
   setGrant(await desk<{url:string;code:string}>('models','POST',{action:'subscription-login',device}));
  }catch(e){note(String(e));}finally{wait(false);}
 }
 const orderedEntries=entries.map(entry=>({
  entry,id:modelBrand(entry.baseURL)??'',name:entry.displayName||entry.model,
 })).sort((a,b)=>Number(b.entry.active)-Number(a.entry.active)||compareModelVendors(a,b));
 const loginProviders=[
  {id:'openai',name:'ChatGPT',detail:'使用 Codex 订阅',onClick:()=>start(undefined,'auth')},
  {id:'openrouter',name:'OpenRouter',detail:'授权后使用 Auto Router',onClick:()=>void loginOpenRouter()},
  {id:'minimax',name:'MiniMax 中国',detail:'使用 MiniMax 账户授权',onClick:()=>void startDevice('minimax-cn','MiniMax 中国')},
  {id:'minimax',name:'MiniMax 国际',detail:'使用 MiniMax 账户授权',onClick:()=>void startDevice('minimax-global','MiniMax 国际')},
  {id:'nous',name:'Nous Portal',detail:'使用 Nous 订阅登录',onClick:()=>void startDevice('nous','Nous Portal')},
  {id:'grok',name:'xAI Grok',detail:'使用支持 API 的 Grok 订阅',onClick:()=>void startDevice('xai','xAI Grok')},
 ].sort(compareModelVendors);
 return <div className="model-desk">
 <section className="model-connections" aria-labelledby="model-connections-title">
 <header className="model-section-head"><h2 id="model-connections-title">已添加模型</h2></header>
 {entries.length===0&&loaded&&<p className="model-empty">还没有模型连接。添加后可供工作台和各 Bot 使用。</p>}
 <div className="model-connection-list">{orderedEntries.map(({entry:e,id:brand})=>{
   const billing=modelBilling(e,brand);
   const account=accounts[e.id];
   const balance=account&&modelAccountText(account);
   const payment=billing.payment;
   const helpLink=account?.kind==='unavailable'&&account.reason==='ram'?billing.permission:undefined;
   return <article className={e.active?"model-connection model-connection--active":"model-connection"} key={e.id}>
    <div className="model-identity">{brand&&<ModelLogo id={brand}/>}<div><h3>{billing.name} · {billing.product}{e.active&&<span className="model-default">正在使用</span>}</h3>
    <p>{e.model}{payment&&<> · <a href={payment.url} target="_blank" rel="noreferrer">{payment.label}</a></>}</p>
    <p>{balance?(account?.kind==='balance'?'账户余额':'')+balance:
      helpLink?<>无法查询，需要 RAM 账单权限，详见 <a href={helpLink.url} target="_blank" rel="noreferrer">{helpLink.label}</a>{hasAliyunBilling(e.baseURL)&&<> · <button type="button" className="model-ram-link" onClick={()=>{start(e);show('ram');}}>补充 RAM 信息</button></>}</>:
      account||accountRequestFailed?billing.account
      ?<>无法查询，请在 <a href={billing.account.url} target="_blank" rel="noreferrer">{billing.account.label}</a> 查询</>
      :'无法查询，请在厂商账单控制台查询'
      :'正在查询余额或额度…'}</p></div></div>
    <div className="desk-end">{e.active?<button type="button" className="model-default-button" disabled>全局默认</button>:<button disabled={busy} onClick={()=>void act('activate',e.id)}>设为默认</button>}<button onClick={()=>start(e)}>编辑</button><button onClick={()=>{sel(e.id);show('remove');note('');}}>删除</button></div>
   </article>;
 })}</div></section>
 <section className="model-add" aria-labelledby="model-add-title">
  <header className="model-section-head"><h2 id="model-add-title">添加新模型</h2></header>
  <section className="model-add-method">
  <h3>登录验证</h3>
  <div className="model-provider-grid model-login-grid">
   {loginProviders.map(p=><ProviderCard key={p.name} brand={p.id} name={p.name} detail={p.detail} onClick={p.onClick} disabled={busy}/>)}
  </div>
  </section>
  <section className="model-add-method">
  <div className="model-catalog-head"><h3>API Key 验证</h3><input type="search" value={query} onChange={e=>setQuery(e.target.value)}
    aria-label="搜索模型供应商" placeholder="搜索供应商或模型"/></div>
  {[false,true].map(platform=>{
    const group=groups.filter(item=>item.platform===platform);
    return group.length>0&&<section key={String(platform)}><h4>{platform?'第三方聚合平台':'模型厂商'}</h4>
      <div className="model-provider-grid model-family-grid">{group.map(item=>{
        const first=item.presets[0]!;
        return item.presets.length===1
          ? <ProviderCard key={item.id} brand={item.id} name={item.name} onClick={()=>choosePreset(first)}/>
          : <div className="model-family" key={item.id}>
              <button type="button" className="model-family-toggle" aria-expanded={openFamily===item.id} onClick={()=>setOpenFamily(openFamily===item.id?'':item.id)}>
                <ModelLogo id={item.id}/><span><strong>{item.name}</strong></span>
              </button>
              {openFamily===item.id&&<div className="model-family-endpoints">{item.presets.map(p=>
                <button key={p.id} type="button" onClick={()=>choosePreset(p)}>
                  <strong>{p.name} · {modelProtocolNames[p.api]}</strong><small>{p.baseURL}</small>
                </button>)}</div>}
            </div>;
      })}</div>
    </section>;
  })}
  {!groups.length&&<p>没有匹配的供应商。</p>}
  </section>
  <section className="model-add-method">
   <h3>本地与自定义模型</h3>
   <p>本机服务需兼容 OpenAI 接口。默认填写 Ollama 地址，可改为其他本机端口。无需密钥的本机服务可保留占位值 local。</p>
   <button type="button" onClick={()=>{start(undefined,'manual');edit({...blank,api:'openai-completions',baseURL:'http://127.0.0.1:11434/v1'});setKey('local');}}>＋ 添加本地模型</button>
   <button className="desk-primary" onClick={()=>start(undefined,initialize?'initialize':'manual')}>＋ 添加自定义模型</button>
  </section>
 </section>
 {mode&&<div className="desk-modal-layer"><section className="desk-modal model-dialog" role="dialog" aria-modal="true" aria-label="模型连接"><button aria-label="关闭" disabled={busy} className="desk-close" onClick={()=>{show('');setKey('');clearRam();setImports([]);}}>×</button><h2>{mode==='device'?deviceProvider+' 登录':mode==='remove'?'删除模型':mode==='ram'?'补充 RAM 信息':id?'编辑模型':mode==='manual'||mode.startsWith('initialize')?'添加自定义模型':mode==='import'?'导入本地配置':'添加模型'}</h2>
 {mode==='device'&&<>{busy?<p>正在向供应商请求设备码…</p>:device&&<>
   <p>在供应商网页完成授权后，Chives 会验证模型连接。</p>
   <p>设备码 <strong>{device.code}</strong></p>
   <a href={device.url} target="_blank" rel="noreferrer">前往 {deviceProvider} 授权 ↗</a>
 </>}</>}
 {mode==='ram'&&<form className="model-custom" onSubmit={e=>{e.preventDefault();void saveRam();}}>
  {ramFields}
  <div className="desk-end"><button className="desk-primary" disabled={busy||!ramReady}>{busy?'保存中…':'保存 RAM 信息'}</button></div>
 </form>}
 {mode==='preset'&&preset&&<form className="model-custom model-preset-form" onSubmit={e=>{e.preventDefault();void act(initialize?'initialize-save':'verify-save');}}>
  <div className="model-identity"><ModelLogo id={modelBrand(preset.baseURL)??preset.brand??preset.id}/><div><strong>{preset.name}</strong><p>{modelProtocolNames[preset.api]} · {preset.baseURL}</p></div></div>
  {preset.platform&&<p>请填写此平台签发的 API Key。</p>}
  <label>API Key<input required autoFocus disabled={busy} type="password" autoComplete="new-password" value={key} onChange={e=>{
   setKey(e.target.value);list([]);note('');
  }}/></label>
  <a href={preset.keys} target="_blank" rel="noreferrer">前往 {preset.name} 获取 API Key ↗</a>
  <div className="model-preset-actions">
   <button type="button" disabled={busy||!key.trim()||!config.model.trim()} onClick={()=>void act('probe')}>测试连接</button>
   <button type="button" disabled={busy||!key.trim()} onClick={()=>void act('discover')}>拉取模型</button>
  </div>
  <label>选择模型<select disabled={busy} value={presetChoices.includes(config.model)?config.model:''} onChange={e=>{
   const model=e.target.value;
   changeModel({model,displayName:preset.name+' · '+model});note('');
  }}><option value="" disabled>请选择模型</option>{presetChoices.map(v=><option key={v}>{v}</option>)}</select></label>
  <details><summary>手动填写模型 ID</summary><label>模型 ID<input disabled={busy} value={config.model} onChange={e=>{
   const model=e.target.value;
   changeModel({model,displayName:preset.name+' · '+model});note('');
  }}/></label></details>
  {caps.efforts.length?controls:<label>思考强度<select disabled><option>跟随模型</option></select><small>此连接暂无可调档位。</small></label>}
  {optionalRam}
  <div className="desk-end"><button type="button" disabled={busy} onClick={()=>start()}>返回供应商</button><button className="desk-primary" disabled={busy||!key.trim()||!config.model.trim()||(showRam&&ramFilled&&!ramReady)}>{busy?'处理中…':'验证并保存'}</button></div>
 </form>}
 {mode==='import'&&<><button disabled={busy} onClick={()=>start(undefined,initialize?'initialize':'manual')}>返回自定义模型</button><p>请选择自己的模型配置 JSON、.env 或 Claude 的 settings.json。支持 OpenAI、Anthropic、DeepSeek 的 API Key，以及含 baseURL、apiKey 的兼容配置。</p><input aria-label="模型配置文件" type="file" onChange={e=>void importJson(e.target.files?.[0])}/>{imports.map(i=><button key={i.displayName} onClick={()=>useImport(i)}>导入 {i.displayName}</button>)}</>}
 {mode==='auth'&&<><div className="model-identity"><ModelLogo id="openai"/><h3>OpenAI · Codex 订阅</h3></div>
 {authorized?<><p>已获得 ChatGPT 账户授权。</p><div className="model-picker"><label>GPT 模型<select aria-label="GPT 模型" disabled={busy} value={config.model} onChange={e=>{
   const rest=without(config,'reasoningEffort','fastMode');
   void saveModelPreference({...rest,model:e.target.value},'model');
 }}>{models.map(m=><option key={m}>{m}</option>)}</select></label></div>{controls}
 <div className="desk-end"><button disabled={busy} onClick={()=>void act('probe')}>验证订阅连接</button><button className="desk-primary" disabled={busy} onClick={()=>void act('save')}>保存模型</button></div></>:
 <><p>用购买套餐的 ChatGPT 账户登录，授权后即可为 Chives 选择 GPT 模型。</p>
 {grant?<p><a href={grant.url} target="_blank" rel="noreferrer">前往 OpenAI 完成授权 ↗</a>{grant.code&&<>&#x3000;一次性设备码 <strong>{grant.code}</strong></>}</p>:<button className="desk-primary" disabled={busy} onClick={()=>void login()}>使用 ChatGPT 登录</button>}
 {grant&&!grant.code&&<button disabled={busy} onClick={()=>void login(true)}>改用设备码授权</button>}</>}
 <button onClick={()=>start()}>返回供应商</button></>}
 {mode==='remove'&&<><p>将移除这条连接和它在 Chives 中保存的密钥。</p><button disabled={busy} onClick={()=>void act('delete')}>确认删除</button></>}
 {(mode==='manual'||mode==='initialize')&&<form className="model-custom" onSubmit={e=>{e.preventDefault();void act(initialize?'initialize-save':'verify-save');}}>
  <div className="model-custom-fields">
   {txt('displayName','显示名称','DeepSeek')}
   {txt('notes','备注','例如：团队研究专用')}
   {txt('website','官网链接','https://platform.deepseek.com/')}
   {txt('baseURL','API 请求地址','https://api.deepseek.com/v1',true)}
   <label>API Key<input required={!id} type="password" autoComplete="new-password" value={key}
     placeholder={id?'同一地址可留空沿用密钥':'粘贴 DeepSeek 平台生成的 API Key'} onChange={e=>{setKey(e.target.value);list([]);}}/></label>
   {protocol}
  </div>
  <div className="model-model-field">
   {txt('model',initialize?'模型 ID（可留空自动选择）':'模型 ID','deepseek-flash',!initialize)}
   <button type="button" disabled={busy||!config.baseURL.trim()||!config.api||(!id&&!key.trim())} onClick={()=>void act('discover')}>获取模型列表</button>
  </div>
  {!!models.length&&<label>可用模型<select value={models.includes(config.model)?config.model:''} onChange={e=>changeModel({model:e.target.value})}><option value="" disabled>请选择</option>{models.map(v=><option key={v}>{v}</option>)}</select></label>}
  <details><summary>高级选项</summary><div className="model-custom-fields">
   {countField('contextWindow','上下文窗口（Token）','1000000')}
   {countField('maxTokens','最大输出（Token）','8192')}
  </div>
  {config.api==='openai-completions'&&<label className="model-checkbox"><input type="checkbox" role="switch" disabled={busy} checked={config.deepseekThinking} onChange={e=>{
   const rest=without(config,'reasoningEffort','fastMode');
   void saveModelPreference({...rest,deepseekThinking:e.target.checked},'thinking');
 }}/> 启用 DeepSeek 思考参数</label>}
  {controls}</details>
  {optionalRam}
  <div className="desk-end">
   {!id&&<button type="button" disabled={busy} onClick={()=>start(undefined,'import')}>导入本地配置</button>}
   <button type="button" disabled={busy||!config.baseURL.trim()||!config.api||!config.model.trim()||(!id&&!key.trim())} onClick={()=>void act('probe')}>测试连接</button>
   <button className="desk-primary" disabled={busy||!config.baseURL.trim()||!config.api||(!initialize&&!config.model.trim())||(!id&&!key.trim())||(showRam&&ramFilled&&!ramReady)}>{busy?'验证中…':'验证并保存'}</button>
  </div>
 </form>}
 <p role="status">{msg}</p></section></div>}{!mode&&msg&&<p role="status">{msg}</p>}
 </div>;
}
