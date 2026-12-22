import type {ModelAccount} from '@chives/server/protocol';
import {modelPresets} from './modelPresets';

type BillingLink={url:string;label:string};
type Connection={baseURL:string;api:string;displayName?:string;website?:string};
type Billing={name:string;product:string;payment?:BillingLink;account?:BillingLink;permission?:BillingLink};

const link=(url:string,label:string):BillingLink=>({url,label});
const codexUsage=link('https://chatgpt.com/codex/settings/usage','Codex 用量页');
const dashscopeAccount=link('https://usercenter2.aliyun.com/finance/fund-management','阿里云费用与成本');
const ramPermission=link('https://help.aliyun.com/zh/user-center/developer-reference/api-bssopenapi-2017-12-14-queryaccountbalance','阿里云 RAM 授权说明');
const mimoBalance=link('https://platform.xiaomimimo.com/console/balance','小米 MiMo 账户余额');
const siliconAccount=link('https://cloud.siliconflow.cn/me/account/charge','硅基流动余额充值');

export function modelBilling(connection:Connection,brand:string):Billing {
  const url=URL.parse(connection.baseURL);
  const endpoint=(url?.hostname??'')+(url?.pathname??'');
  const product=/token.?plan/i.test(endpoint)?'Token Plan':/step.?plan/i.test(endpoint)?'Step Plan':
    /coding|\/plan\//i.test(endpoint)?'Coding Plan':'API Key 计费';
  if(connection.api==='openai-codex-subscription')return {
    name:'OpenAI',product:'Codex 订阅',payment:link(codexUsage.url,'用量与购买额度'),account:codexUsage,
  };
  if(brand==='deepseek')return {
    name:'DeepSeek',product,payment:link('https://platform.deepseek.com/top_up','充值'),
    account:link('https://platform.deepseek.com/transactions','DeepSeek 账单页'),
  };
  if(brand==='xiaomimimo'){
    const balance=url?.hostname.startsWith('token-plan')?link('https://platform.xiaomimimo.com/console/plan-manage','小米 MiMo 套餐管理'):mimoBalance;
    return {name:'小米 MiMo',product:balance===mimoBalance?product:'Token Plan',payment:link(balance.url,balance===mimoBalance?'充值':'管理套餐'),account:balance};
  }
  if(brand==='qwen')return {
    name:'阿里云百炼',product,payment:link('https://usercenter2.aliyun.com/finance/fund-management/recharge','充值'),
    account:dashscopeAccount,permission:ramPermission,
  };
  if(brand==='siliconcloud'){
    const account=url?.hostname==='api.siliconflow.cn'?siliconAccount:link('https://cloud.siliconflow.com','SiliconFlow 控制台');
    return {name:'硅基流动',product,payment:link(account.url,'充值'),account};
  }
  if(brand==='doubao')return {
    name:'火山引擎',product,payment:link('https://console.volcengine.com/finance/recharge','充值'),
    account:link('https://console.volcengine.com/finance','火山引擎费用中心'),
  };
  if(brand==='minimax'){
    const host=url?.hostname==='api.minimax.cn'||url?.pathname.includes('/minimax-cn/')?'platform.minimax.cn':'platform.minimax.io';
    const account=link('https://'+host+'/user-center/basic-information/interface-key','MiniMax 开放平台');
    return {name:'MiniMax',product:url?.hostname==='127.0.0.1'?'M Plan 订阅':product,
      payment:link('https://'+host+'/user-center/payment','充值与套餐'),account};
  }
  if(brand==='openrouter'){
    const account=link('https://openrouter.ai/settings/credits','OpenRouter 额度');
    return {name:'OpenRouter',product,payment:link(account.url,'充值'),account};
  }
  if(brand==='openai'){
    const account=link('https://platform.openai.com/settings/organization/billing/overview','OpenAI API 账单');
    return {name:'OpenAI',product,payment:link(account.url,'充值和账单'),account};
  }
  if(brand==='claude'){
    const account=link('https://console.anthropic.com/settings/billing','Anthropic 账单');
    return {name:'Anthropic',product,payment:link(account.url,'充值和账单'),account};
  }
  if(brand==='gemini'){
    const account=link('https://aistudio.google.com/usage','Google AI Studio 用量');
    return {name:'Google Gemini',product,payment:link('https://console.cloud.google.com/billing','管理账单'),account};
  }
  const preset=modelPresets.find(p=>p.baseURL===connection.baseURL)??modelPresets.find(p=>URL.parse(p.baseURL)?.hostname===url?.hostname);
  const name=preset?.name??connection.displayName?.split(' · ')[0]??url?.hostname??'自定义厂商';
  const site=URL.parse(connection.website??preset?.keys??'');
  const account=site?.protocol==='https:'?link(site.href,name+'控制台'):undefined;
  return {name,product,...(account?{account,payment:link(account.url,'厂商控制台')}:{})};
}

export function modelAccountText(account:ModelAccount){
  if(account.kind==='balance')return account.amounts.map(({value,currency})=>currency==='CNY'?value+'元':value+' '+currency).join(' / ');
  if(account.kind==='weekly'){
    const parts=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',timeZone:'Asia/Shanghai'}).formatToParts(account.resetsAt);
    const month=parts.find(part=>part.type==='month')?.value;
    const day=parts.find(part=>part.type==='day')?.value;
    return '周额度剩余'+account.remaining+'%，于'+month+'月'+day+'日重置';
  }
}
