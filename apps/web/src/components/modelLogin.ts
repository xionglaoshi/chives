import {appPath} from '../appPath';
import {desk} from './deskApi';

const stateKey='chives.model.login';
export const modelLoginResult='chives.model.result';

export async function openOpenRouterLogin(){
  const callback=new URL(appPath('/provider-callback.html'),location.origin).href;
  const {state,url}=await desk<{state:string;url:string}>('models','POST',{action:'openrouter-login',callback});
  sessionStorage.setItem(stateKey,state);
  location.assign(url);
}

export async function finishModelLogin(){
  const raw=sessionStorage.getItem('chives.model.callback');
  if(!raw)return;
  sessionStorage.removeItem('chives.model.callback');
  const expected=sessionStorage.getItem(stateKey);
  sessionStorage.removeItem(stateKey);
  let message='OpenRouter 登录已取消。';
  try{
    const {state,code,error}=JSON.parse(raw) as {state:string;code:string|null;error:boolean};
    if(!expected||state!==expected)throw Error('OpenRouter 登录会话已失效，请重新发起。');
    if(code&&!error){
      await desk('models','POST',{action:'openrouter-finish',state,code});
      message='OpenRouter 已连接，模型已保存。';
    }
  }catch(e){message=e instanceof Error?e.message:'OpenRouter 登录失败，请重试。';}
  sessionStorage.setItem(modelLoginResult,message);
}
