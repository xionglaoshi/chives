import {appPath} from '../appPath';
import logoFiles from './modelProviderLogos.json';
import ccSwitchEndpoints from './ccSwitchModelEndpoints.json';

export interface ModelPreset {
  id:string;
  brand?:string;
  name:string;
  label:string;
  model:string;
  baseURL:string;
  api:'openai-completions'|'openai-responses'|'anthropic-messages';
  keys:string;
  deepseekThinking:boolean;
  platform?:boolean;
  models?:readonly string[];
}
const builtInPresets:readonly ModelPreset[]=[
  {id:'deepseek',name:'DeepSeek',label:'DeepSeek Flash',model:'deepseek-flash',baseURL:'https://api.deepseek.com/v1',
    api:'openai-completions',keys:'https://platform.deepseek.com/api_keys',deepseekThinking:true},
  {id:'openai',name:'OpenAI',label:'GPT-5 mini',model:'gpt-5-mini',baseURL:'https://api.openai.com/v1',
    api:'openai-responses',keys:'https://platform.openai.com/api-keys',deepseekThinking:false},
  {id:'claude',name:'Anthropic',label:'Claude Haiku 5.5',model:'claude-haiku-5-5',baseURL:'https://api.anthropic.com/v1',
    api:'anthropic-messages',keys:'https://console.anthropic.com/settings/keys',deepseekThinking:false},
  {id:'qwen',name:'阿里云百炼',label:'通义千问 Plus（北京）',model:'qwen-plus',baseURL:'https://dashscope.aliyuncs.com/compatible-mode/v1',
    api:'openai-completions',keys:'https://bailian.console.aliyun.com/',deepseekThinking:false},
  {id:'moonshot',name:'月之暗面',label:'Kimi K2.5',model:'kimi-k2.5',baseURL:'https://api.moonshot.cn/v1',
    api:'openai-completions',keys:'https://platform.moonshot.cn/console/api-keys',deepseekThinking:false},
  {id:'openrouter',name:'OpenRouter',label:'Auto Router',model:'openrouter/auto',baseURL:'https://openrouter.ai/api/v1',
    api:'openai-completions',keys:'https://openrouter.ai/settings/keys',deepseekThinking:false,platform:true},
  {id:'minimax',name:'MiniMax（中国）',label:'MiniMax-M2.7',model:'MiniMax-M2.7',baseURL:'https://api.minimax.cn/anthropic/v1',
    api:'anthropic-messages',keys:'https://platform.minimax.cn/',deepseekThinking:false},
  {id:'minimax-global',name:'MiniMax（国际）',label:'MiniMax-M2.7',model:'MiniMax-M2.7',baseURL:'https://api.minimax.io/anthropic/v1',
    api:'anthropic-messages',keys:'https://platform.minimax.io/',deepseekThinking:false,brand:'minimax'},
  {id:'zhipu',name:'智谱 GLM',label:'glm-4.7-flash',model:'glm-4.7-flash',baseURL:'https://open.bigmodel.cn/api/paas/v4',
    api:'openai-completions',keys:'https://open.bigmodel.cn/usercenter/apikeys',deepseekThinking:false},
  {id:'zai',name:'Z.ai（国际）',label:'glm-4.7-flash',model:'glm-4.7-flash',baseURL:'https://api.z.ai/api/paas/v4',
    api:'openai-completions',keys:'https://z.ai/manage-apikey/apikey-list',deepseekThinking:false,brand:'zhipu'},
  {id:'gemini',name:'Google Gemini',label:'gemini-3.5-flash',model:'gemini-3.5-flash',baseURL:'https://generativelanguage.googleapis.com/v1beta/openai',
    api:'openai-completions',keys:'https://aistudio.google.com/app/apikey',deepseekThinking:false},
  {id:'doubao',name:'火山方舟',label:'doubao-seed-2-0-lite-260215',model:'doubao-seed-2-0-lite-260215',baseURL:'https://ark.cn-beijing.volces.com/api/v3',
    api:'openai-completions',keys:'https://console.volcengine.com/ark',deepseekThinking:false},
  {id:'tencent',name:'腾讯云 TokenHub',label:'hy3',model:'hy3',baseURL:'https://tokenhub.tencentmaas.com/v1',
    api:'openai-completions',keys:'https://console.cloud.tencent.com/',deepseekThinking:false},
  {id:'stepfun',name:'阶跃星辰',label:'step-3.5-flash',model:'step-3.5-flash',baseURL:'https://api.stepfun.com/v1',
    api:'openai-completions',keys:'https://platform.stepfun.com/',deepseekThinking:false},
  {id:'xiaomimimo',name:'小米 MiMo',label:'mimo-v2.6-flash',model:'mimo-v2.6-flash',baseURL:'https://api.xiaomimimo.com/v1',
    api:'openai-completions',keys:'https://platform.xiaomimimo.com/',deepseekThinking:false},
  {id:'longcat',name:'美团 LongCat',label:'LongCat-2.5',model:'LongCat-2.5',baseURL:'https://api.longcat.chat/openai',
    api:'openai-completions',keys:'https://longcat.chat/platform',deepseekThinking:false},
  {id:'grok',name:'xAI Grok',label:'grok-4.6',model:'grok-4.6',baseURL:'https://api.x.ai/v1',
    api:'openai-completions',keys:'https://console.x.ai/',deepseekThinking:false},
  {id:'mistral',name:'Mistral AI',label:'mistral-small-latest',model:'mistral-small-latest',baseURL:'https://api.mistral.ai/v1',
    api:'openai-completions',keys:'https://console.mistral.ai/',deepseekThinking:false},
  {id:'siliconcloud',name:'硅基流动',label:'deepseek-ai/DeepSeek-V4-Flash',model:'deepseek-ai/DeepSeek-V4-Flash',baseURL:'https://api.siliconflow.cn/v1',
    api:'openai-completions',keys:'https://cloud.siliconflow.cn/account/ak',deepseekThinking:false,platform:true},
  {id:'modelscope',name:'魔搭社区',label:'Qwen/Qwen3-Coder-30B-A3B-Instruct',model:'Qwen/Qwen3-Coder-30B-A3B-Instruct',baseURL:'https://api-inference.modelscope.cn/v1',
    api:'openai-completions',keys:'https://modelscope.cn/my/myaccesstoken',deepseekThinking:false,platform:true},
  {id:'groq',name:'Groq',label:'openai/gpt-oss-120b',model:'openai/gpt-oss-120b',baseURL:'https://api.groq.com/openai/v1',
    api:'openai-completions',keys:'https://console.groq.com/keys',deepseekThinking:false,platform:true},
  {id:'cerebras',name:'Cerebras',label:'gpt-oss-120b',model:'gpt-oss-120b',baseURL:'https://api.cerebras.ai/v1',
    api:'openai-completions',keys:'https://cloud.cerebras.ai/',deepseekThinking:false,platform:true},
  {id:'deepinfra',name:'DeepInfra',label:'openai/gpt-oss-120b',model:'openai/gpt-oss-120b',baseURL:'https://api.deepinfra.com/v1/openai',
    api:'openai-completions',keys:'https://deepinfra.com/dash/api_keys',deepseekThinking:false,platform:true},
  {id:'fireworks',name:'Fireworks AI',label:'accounts/fireworks/routers/kimi-latest',model:'accounts/fireworks/routers/kimi-latest',baseURL:'https://api.fireworks.ai/inference/v1',
    api:'openai-completions',keys:'https://app.fireworks.ai/',deepseekThinking:false,platform:true},
  {id:'nvidia',name:'NVIDIA NIM',label:'nvidia/nemotron-3-nano-30b-a3b',model:'nvidia/nemotron-3-nano-30b-a3b',baseURL:'https://integrate.api.nvidia.com/v1',
    api:'openai-completions',keys:'https://build.nvidia.com/',deepseekThinking:false,platform:true},
  {id:'huggingface',name:'Hugging Face',label:'openai/gpt-oss-120b',model:'openai/gpt-oss-120b',baseURL:'https://router.huggingface.co/v1',
    api:'openai-completions',keys:'https://huggingface.co/settings/tokens',deepseekThinking:false,platform:true},
  {id:'novita',name:'Novita AI',label:'xiaomimimo/mimo-v2.6-flash',model:'xiaomimimo/mimo-v2.6-flash',baseURL:'https://api.novita.ai/openai',
    api:'openai-completions',keys:'https://novita.ai/',deepseekThinking:false,platform:true},
] as const;


const preferredAuthors=['claude','openai','gemini','deepseek'];
// OpenRouter text request share, week beginning 2026-11-30.
const usageOrder=['deepseek','openai','gemini','zhipu','claude','qwen','mistral','tencent','nvidia'];
const authorOrder=[...new Set([...preferredAuthors,...usageOrder])];
const families:Readonly<Record<string,string>>={
  anthropic:'claude',kimi:'moonshot',zai:'zhipu',qwencloud:'qwen',qianwenai:'qwen',
  hunyuan:'tencent',huoshan:'doubao',byteplus:'doubao',xai:'grok',siliconflow:'siliconcloud',
  'minimax-global':'minimax',
};
const names:Readonly<Record<string,string>>={
  claude:'Claude',doubao:'火山引擎 / BytePlus',gemini:'Gemini',minimax:'MiniMax',
  moonshot:'月之暗面 Kimi',qwen:'阿里云 / Qwen',tencent:'腾讯云',zhipu:'智谱 GLM / Z.ai',
  bailing:'蚂蚁百灵',baidu:'百度千帆',astron:'讯飞星辰',qiniu:'七牛云',stepfun:'阶跃星辰',
};

function modelFamily(p:ModelPreset){
  const brand=p.brand??p.id;
  return families[brand]??brand;
}

function supportedApi(api:string):api is ModelPreset['api']{
  return api==='openai-completions'||api==='openai-responses'||api==='anthropic-messages';
}

function endpointKey(p:Pick<ModelPreset,'api'|'baseURL'>){
  const base=p.baseURL.replace(/\/$/,'');
  return p.api+':'+(p.api==='anthropic-messages'&&!base.endsWith('/v1')?base+'/v1':base);
}

const endpoints=new Map(builtInPresets.map(p=>[endpointKey(p),p]));
for(const source of ccSwitchEndpoints){
  if(!supportedApi(source.api)||!source.models[0])continue;
  const dedup=endpointKey({baseURL:source.baseURL,api:source.api});
  const existing=endpoints.get(dedup);
  if(existing){
    endpoints.set(dedup,{...existing,models:[...new Set([existing.model,...source.models])]});
    continue;
  }
  endpoints.set(dedup,{
    ...source,id:dedup,label:source.models[0],model:source.models[0],api:source.api,
    deepseekThinking:source.api==='openai-completions'&&source.brand==='deepseek',
  });
}
export const modelPresets=[...endpoints.values()];
const manufacturerIds=new Set(modelPresets.filter(p=>!p.platform).map(modelFamily).concat(authorOrder));

export function modelPresetGroups(query:string){
  const groups=new Map<string,{id:string;name:string;platform:boolean;presets:ModelPreset[]}>();
  const term=query.trim().toLowerCase();
  for(const preset of modelPresets){
    const id=modelFamily(preset);
    const name=names[id]??preset.name;
    if(![id,name,preset.name,preset.label,preset.baseURL,...preset.models??[]].some(value=>value.toLowerCase().includes(term)))continue;
    const group=groups.get(id);
    if(group)group.presets.push(preset);
    else groups.set(id,{id,name,platform:!manufacturerIds.has(id),presets:[preset]});
  }
  return [...groups.values()].sort(compareModelVendors);
}

export const modelProtocolNames:Record<ModelPreset['api'],string>={
  'openai-completions':'Chat Completions','openai-responses':'Responses','anthropic-messages':'Messages',
};

export function compareModelVendors(a:{id:string;name:string},b:{id:string;name:string}){
  const rank=(id:string)=>{const index=authorOrder.indexOf(id);return index<0?authorOrder.length:index;};
  return rank(a.id)-rank(b.id)||(names[a.id]??a.name).localeCompare(names[b.id]??b.name,'zh-CN');
}

const localLogos:Readonly<Record<string,string>>=logoFiles;
export const modelLogo=(id:string)=>Object.hasOwn(localLogos,id)?appPath('/model-providers/'+localLogos[id]):undefined;

export function modelBrand(baseURL:string){
  if(baseURL==='https://chatgpt.com/backend-api')return 'openai';
  const url=URL.parse(baseURL);
  if(url?.hostname==='127.0.0.1'){
    const account=/^\/api\/model-oauth\/(minimax-cn|minimax-global|nous|xai)\/v1$/.exec(url.pathname)?.[1];
    if(account)return account.startsWith('minimax')?'minimax':account==='xai'?'grok':'nous';
  }
  const preset=modelPresets.find(p=>new URL(p.baseURL).hostname===url?.hostname);
  return preset&&modelFamily(preset);
}
