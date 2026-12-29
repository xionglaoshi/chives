import {AsyncLocalStorage} from 'node:async_hooks';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

type Route={host:string;model:string;effort:'xhigh'|'max'};
export const creationRoute=new AsyncLocalStorage<Route>();
export function creationModel(host:string,configured:string,home=process.env.CODEX_HOME||join(homedir(),'.codex')):Route{
  if(host==='codex'||host==='dsh'&&/^gpt-/.test(configured)){
    type Model={slug:string;priority:number;visibility:string;supported_reasoning_levels:{effort:string}[]};
    let selected:Model|undefined;
    try{
      const cache=JSON.parse(readFileSync(join(home,'models_cache.json'),'utf8')) as {models:Model[]};
      selected=cache.models.filter(m=>m.visibility==='list'&&/^[a-z0-9._-]+$/i.test(m.slug)&&
        m.supported_reasoning_levels.some(r=>r.effort==='xhigh')).sort((a,b)=>a.priority-b.priority)[0];
    }catch{/* fail closed when the account has no model inventory */}
    if(!selected)throw Error('未发现支持极高思考的 Codex 模型，请刷新宿主模型列表后重试。');
    return {host,model:selected.slug,effort:'xhigh'};
  }
  if(host==='dsh'&&/^(deepseek|dsh)/i.test(configured))return {host,model:'deepseek-v4-pro',effort:'max'};
  throw Error('当前宿主未提供可核验的极高思考路由，请在宿主连接中选择 Codex 或 DeepSeek。');
}
