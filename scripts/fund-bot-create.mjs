#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const fileCommands=new Map([
  ['--plan','bot-workshop'],
  ['--workshop','bot-workshop'],
  ['--preview','fund-bot-install-preview'],
  ['--import','fund-bot-install'],
  ['--clone','fund-market'],
]);
const accountCommands=new Set(['--status','--pause','--resume','--archive','--restore','--repair']);

async function main() {
  const args = process.argv.slice(2);
  const reviewFlag=args.find(arg=>arg.startsWith('--reviewed=')||arg.startsWith('--years='));
  if(reviewFlag)args.splice(args.indexOf(reviewFlag),1);
  const command=args[0]?.startsWith('--')?args.shift():undefined;
  const subject=args.shift();
  const exportBundle=command==='--export';
  const exportPreview=command==='--export-preview';
  const digest=exportBundle?args.shift():undefined;
  const [port='8888', ...extra]=args;
  const reviewStatus=command==='--review-status';
  const accountCommand=accountCommands.has(command);
  const template=command==='--template';
  if(extra.length||!subject||!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535||
    (template&&!['single','composite'].includes(subject))||
    (exportBundle&&!/^[a-f0-9]{64}$/.test(digest??''))||
    command&&!reviewStatus&&!template&&!fileCommands.has(command)&&!accountCommand&&!exportBundle&&!exportPreview){
    throw Error([
      '用法：node scripts/fund-bot-create.mjs --plan <策略需求 JSON 文件> [本机端口]',
      '      node scripts/fund-bot-create.mjs --workshop <会议请求 JSON 文件> [本机端口]',
      '      node scripts/fund-bot-create.mjs --review-status <Bot ID> [本机端口]',
      '      node scripts/fund-bot-create.mjs [--preview|--import|--clone] <请求 JSON 文件> [本机端口]',
      '      node scripts/fund-bot-create.mjs --template <single|composite> [本机端口]',
      '      node scripts/fund-bot-create.mjs <--status|--pause|--resume|--archive|--restore|--repair> <Bot ID> [本机端口]',
      '      node scripts/fund-bot-create.mjs --export-preview <Bot ID> [本机端口]',
      '      node scripts/fund-bot-create.mjs --export <Bot ID> <预览摘要> [本机端口]',
    ].join('\n'));
  }
  if((reviewStatus||accountCommand||exportBundle||exportPreview)&&!/^[a-z][a-z0-9_]{0,31}$/.test(subject))throw Error('基金 Bot ID 无效');
  const repair=command==='--repair';
  const status=command==='--status';
  const endpoint=reviewStatus?'fund-bot-revisions?weekly=1&botId='+encodeURIComponent(subject):exportBundle?'fund-bot-export?botId='+encodeURIComponent(subject)+'&digest='+digest
    :exportPreview?'fund-bot-export-preview?botId='+encodeURIComponent(subject)
    :template?'fund-bot-install-template?kind='+subject:accountCommand
    ? repair?'fund-bot-repair':'funds/'+encodeURIComponent(subject)
    : fileCommands.get(command)??'fund-bot-install';
  const method=reviewStatus||status||template||exportBundle||exportPreview?'GET':accountCommand&&!repair?'PUT':'POST';
  // Reuse the request UUID after a timeout, including for market orders.
  const body=method==='GET'?undefined:accountCommand
    ? JSON.stringify(repair?{id:subject}:{action:command.slice(2)})
    : await readFile(subject);
  const meeting=endpoint==='bot-workshop'?JSON.parse(body.toString()):undefined;
  if(meeting&&reviewFlag)throw Error('会议参数请写入 JSON');
  const creating=['fund-bot-install','fund-market'].includes(endpoint);
  const decision=reviewFlag?.split('=')[1]??'3';
  const approved=reviewFlag?.startsWith('--reviewed=');
  if(creating&&!(approved?/^[0-9a-f]{64}$/:/^[1-5]$/).test(decision))throw Error('请指定 --years=1至5 或 --reviewed=结果摘要');
  async function send(payload,simulation=false){
    const response = await fetch('http://127.0.0.1:'+port+'/api/settings/desk/'+endpoint,{
      method,
      headers:{...(creating?{[approved?'X-Chives-Reviewed':'X-Chives-Simulate']:decision}:{}),'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'},
      body:payload,
      redirect:'error',
      signal:AbortSignal.timeout(creating||simulation?43200000:accountCommand||method==='GET'?30_000:650_000),
    });
    const raw = await response.text();
    if (!response.ok) throw Error('基金 Bot 操作失败（HTTP '+response.status+'）\n'+raw);
    return JSON.parse(raw);
  }
  async function plan({profile,message,years,pool,source}){
    if(pool?.length)throw Error('已取消模板选择，请在 message 中描述投资方法。');
    if(typeof message!=='string'||!message.trim()||message.length>5000||
      years!==undefined&&(!Number.isInteger(years)||years<1||years>5))throw Error('请填写策略需求 message 及 1 至 5 年的模拟周期');
    const {id,revision}=await send(JSON.stringify({action:'start',mode:source?'adapt':'new',message:source,profile}));
    try{
      const draft=await send(JSON.stringify({action:'chat',id,revision,message}));
      if(!draft.proposal||draft.pending.length||draft.problem)return draft;
      return await send(JSON.stringify({action:'simulate',id,revision:draft.revision,digest:draft.proposal.digest,years}),true);
    }catch(error){
      throw Error('会议 '+id+' 已开始，请先 read 核对进度。'+error.message);
    }
  }
  const parsed=command==='--plan'?await plan(meeting):await send(body,['simulate','select','preview','accept'].includes(meeting?.action));
  process.stdout.write(JSON.stringify(template?{requestId:randomUUID(),package:parsed}:parsed,null,2)+'\n');
}

main().catch(error=>{
  console.error(error.message);
  process.exitCode=1;
});
