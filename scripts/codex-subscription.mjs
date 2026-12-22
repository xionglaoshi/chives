// Use the same provider catalog and locked credential store as the selected dsh kernel.
import {createRequire} from 'node:module';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {existsSync,readdirSync,readFileSync} from 'node:fs';
const [home,version,action,model]=process.argv.slice(2);
const id='openai-codex';
const cache=join(process.env.npm_config_cache||fileURLToPath(new URL('../runtime/npm-cache/',import.meta.url)),'_npx');
const emit=value=>console.log(JSON.stringify(value));
// The CLI account catalog can advertise new chat models before the kernel ships them.
function subscriptionCatalog(models, getSupportedThinkingLevels) {
 const builtIn = models.getModels(id);
 const catalog = new Map();
 const capabilities = {};
 const dshLevels = ['minimal','low','medium','high','xhigh','max'];
 function nativeEfforts(model) {
  return getSupportedThinkingLevels(model).filter(level => dshLevels.includes(level) &&
    (!model.thinkingLevelMap?.[level] || model.thinkingLevelMap[level] === level));
 }
 const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
 try {
  const cached = JSON.parse(readFileSync(join(codexHome, 'models_cache.json'), 'utf8'));
  for (const entry of cached.models) {
   if (entry.visibility !== 'list' || typeof entry.slug !== 'string' || !/^gpt-[a-z0-9.-]+$/.test(entry.slug)) continue;
   const native = models.getModel(id, entry.slug);
   const advertised = entry.supported_reasoning_levels?.map(level => level.effort);
   const efforts = Array.isArray(advertised) ? dshLevels.filter(level => advertised.includes(level)) : native ? nativeEfforts(native) : [];
   capabilities[entry.slug] = {efforts, fast: entry.service_tiers?.some(tier => tier.id === 'priority') === true ||
     entry.additional_speed_tiers?.includes('fast') === true};
   if (native) { catalog.set(entry.slug, native); continue; }
   const transport = builtIn[0];
   if (!transport || !Number.isSafeInteger(entry.context_window) || entry.context_window <= 0) continue;
   catalog.set(entry.slug, {
    id: entry.slug, name: entry.display_name || entry.slug, api: transport.api, provider: id,
    baseUrl: transport.baseUrl, cost: transport.cost, contextWindow: entry.context_window,
    maxTokens: Math.min(8192, entry.context_window),
    input: entry.input_modalities?.includes('image') ? ['text','image'] : ['text'],
    thinkingLevelMap: { off: null, ...Object.fromEntries(efforts.map(level => [level,level])) },
    reasoning: Array.isArray(entry.supported_reasoning_levels) && entry.supported_reasoning_levels.length > 0
   });
  }
 } catch { /* Standalone installations use the kernel catalog. */ }
 for (const native of builtIn) if (!catalog.has(native.id)) catalog.set(native.id, native);
 for (const native of builtIn) capabilities[native.id] ??= {efforts:nativeEfforts(native),fast:false};
 return {catalog, capabilities};
}

async function main(){
 const installed=join(dirname(home),'harness/embedded/node_modules/@deepseek-ai/dsh/lib/bin.js');
 const candidates=installed?[join(dirname(installed),'..','package.json')]:[];
 if(existsSync(cache))candidates.push(...readdirSync(cache).map(dir=>join(cache,dir,'node_modules/@deepseek-ai/dsh/package.json')));
 const manifest=candidates.find(file=>{
  try{const pkg=JSON.parse(readFileSync(file));return pkg.name==='@deepseek-ai/dsh' && pkg.version===version;}catch{return false;}
 });
 if(!manifest)throw Error('kernel');
 const req=createRequire(manifest);
 const load=name=>import(pathToFileURL(name.startsWith('@earendil-works/pi-ai/')
  ?join(dirname(manifest),'../../',name.replace('pi-ai/','pi-ai/dist/')+'.js')
  :req.resolve(name)).href);
 const [{Context,Service},{LocalCredentialProvider},{credentialKey},{createModels,getSupportedThinkingLevels},{openaiCodexProvider}]=await Promise.all([
  '@deepseek-ai/cordis','@deepseek-ai/dsh-credentials-local','@deepseek-ai/dsh-credentials','@earendil-works/pi-ai/models','@earendil-works/pi-ai/providers/openai-codex'
 ].map(load));
 const storage=new LocalCredentialProvider(new Context(),{dshHome:home,watch:false});
 const init=storage[Service.init]();const {value:dispose}=await init.next();await init.next();
 const address=credentialKey('llm-pi-ai',id);
 const credentials={
  read:async()=> (await storage.readRecord(address))?.payload,
  modify:async(_,mutate)=>(await storage.modifyRecord(address,async old=>{
   const next=await mutate(old?.payload);return next?{kind:'grant',payload:JSON.parse(JSON.stringify(next))}:undefined;
  }))?.payload,
  list:async()=> (await storage.readRecord(address))?[{providerId:id,type:'oauth'}]:[],
  delete:()=>storage.deleteRecord(address)
 };
 try{
  const models=createModels({credentials});
  const provider=openaiCodexProvider();
  models.setProvider(provider);
  if(action==='login'){
   await models.login(id,'oauth',{signal:AbortSignal.timeout(10*60_000),
    prompt:async p=>{if(p.type==='select')return model==='device'?'device_code':'browser';
     if(p.type==='manual_code')return new Promise((_,reject)=>p.signal.addEventListener('abort',()=>reject(Error('closed')),{once:true}));
     throw Error('unsupported prompt');},
    notify:n=>{if(n.type==='auth_url')emit({url:n.url,code:''});
     if(n.type==='device_code')emit({url:n.verificationUri,code:n.userCode});}
   });
  }else if(action==='status'){
   const {catalog,capabilities}=subscriptionCatalog(models,getSupportedThinkingLevels);
   emit({capabilities,authorized:(await storage.readRecord(address))?.kind==='grant',models:[...catalog.keys()]});
  }else if(action==='usage'){
   await models.getAuth(id);
   const grant=await credentials.read();
   if(typeof grant?.access!=='string')throw Error('missing authorization');
   const fetchUsage=token=>fetch('https://chatgpt.com/backend-api/wham/usage',{
    headers:{Authorization:'Bearer '+token.access,...(token.accountId?{'ChatGPT-Account-Id':token.accountId}:{})},
    signal:AbortSignal.timeout(12000),redirect:'error',
   });
   let res=await fetchUsage(grant);
   if(res.status===401){
    const rejected=await res.json().catch(()=>null);
    if(rejected?.error?.code==='token_expired'){
     // Recheck under the DSH credential-store lock in case another process renewed it.
     await storage.modifyRecord(address,async current=>{
      const saved=current?.payload;
      if(saved?.type!=='oauth'||saved.access!==grant.access)return undefined;
      const renewed=await provider.auth.oauth.refresh(saved,AbortSignal.timeout(15000));
      return {kind:'grant',payload:JSON.parse(JSON.stringify(renewed))};
     });
     const renewed=await credentials.read();
     if(typeof renewed?.access==='string'&&renewed.access!==grant.access)res=await fetchUsage(renewed);
    }
   }
   if(!res.ok)throw Error('usage request failed');
   const {rate_limit}=await res.json();
   const week=[rate_limit?.primary_window,rate_limit?.secondary_window].find(window=>window?.limit_window_seconds===604800);
   if(!week||!Number.isFinite(week.used_percent)||!Number.isSafeInteger(week.reset_at)||week.reset_at<=0)
    emit({kind:'unavailable',reason:'unsupported'});
   else emit({kind:'weekly',remaining:Math.max(0,Math.min(100,100-week.used_percent)),resetsAt:week.reset_at*1000});
  }else if(action==='complete'){
   if(!(await credentials.read()))throw Error('missing authorization');
   const m=subscriptionCatalog(models,getSupportedThinkingLevels).catalog.get(model);if(!m)throw Error('model');
   const {instructions,text,reasoningEffort,fastMode}=JSON.parse(readFileSync(0,'utf8'));
   let sent=null,served=null,usage=null;
   const answer=await models.complete(m,{systemPrompt:instructions,messages:[{role:'user',content:text,timestamp:Date.now()}]},{
    signal:AbortSignal.timeout(105000), ...(reasoningEffort?{reasoningEffort}:{}), ...(fastMode?{serviceTier:'priority'}:{}),
    onPayload(body){sent={model:body.model,effort:body.reasoning?.effort??null,tier:body.service_tier??null};},
    onProviderStreamEvent(event){const r=event?.response;if(r?.usage)usage=r.usage;
     if(r&&['response.completed','response.incomplete','response.failed'].includes(event.type))served={model:r.model??null,effort:r.reasoning?.effort??null,tier:r.service_tier??null};}
   }).catch(()=>null);
   const output=answer?.content?.filter(x=>x.type==='text').map(x=>x.text).join('').trim()??'';
   const failed=!output||answer?.stopReason==='error'||answer?.stopReason==='aborted';
   emit({text:output,sent,served,usage,failed});
  }else throw Error('unknown action');
 }finally{await dispose();}
}
main().catch(e=>{process.exitCode=1;});
