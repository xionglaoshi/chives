#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const fileCommands=new Map([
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
  const accountCommand=accountCommands.has(command);
  const template=command==='--template';
  if(extra.length||!subject||!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535||
    (template&&!['single','composite'].includes(subject))||
    (exportBundle&&!/^[a-f0-9]{64}$/.test(digest??''))||
    command&&!template&&!fileCommands.has(command)&&!accountCommand&&!exportBundle&&!exportPreview){
    throw Error([
      '用法：node scripts/fund-bot-create.mjs [--preview|--import|--clone] <请求 JSON 文件> [本机端口]',
      '      node scripts/fund-bot-create.mjs --template <single|composite> [本机端口]',
      '      node scripts/fund-bot-create.mjs <--status|--pause|--resume|--archive|--restore|--repair> <Bot ID> [本机端口]',
      '      node scripts/fund-bot-create.mjs --export-preview <Bot ID> [本机端口]',
      '      node scripts/fund-bot-create.mjs --export <Bot ID> <预览摘要> [本机端口]',
    ].join('\n'));
  }
  if((accountCommand||exportBundle||exportPreview)&&!/^[a-z][a-z0-9_]{0,31}$/.test(subject))throw Error('基金 Bot ID 无效');
  const repair=command==='--repair';
  const status=command==='--status';
  const endpoint=exportBundle?'fund-bot-export?botId='+encodeURIComponent(subject)+'&digest='+digest
    :exportPreview?'fund-bot-export-preview?botId='+encodeURIComponent(subject)
    :template?'fund-bot-install-template?kind='+subject:accountCommand
    ? repair?'fund-bot-repair':'funds/'+encodeURIComponent(subject)
    : fileCommands.get(command)??'fund-bot-install';
  const method=status||template||exportBundle||exportPreview?'GET':accountCommand&&!repair?'PUT':'POST';
  // Reuse the request UUID after a timeout, including for market orders.
  const body=method==='GET'?undefined:accountCommand
    ? JSON.stringify(repair?{id:subject}:{action:command.slice(2)})
    : await readFile(subject);
  const creating=['fund-bot-install','fund-market'].includes(endpoint);
  const decision=reviewFlag?.split('=')[1]??'3';
  const approved=reviewFlag?.startsWith('--reviewed=');
  if(creating&&!(approved?/^[0-9a-f]{64}$/:/^[1-5]$/).test(decision))throw Error('请指定 --years=1至5 或 --reviewed=结果摘要');
  const response = await fetch('http://127.0.0.1:'+port+'/api/settings/desk/'+endpoint,{
    method,
    headers:{...(creating?{[approved?'X-Chives-Reviewed':'X-Chives-Simulate']:decision}:{}),'X-Chives-Kernel-Manager':'local','Content-Type':'application/json'},
    body,
    // A creation package can replay four dates and an earlier entry signal.
    signal:AbortSignal.timeout(creating?43200000:accountCommand||method==='GET'?30_000:210_000),
  });
  const raw = await response.text();
  if (!response.ok) throw Error('基金 Bot 操作失败（HTTP '+response.status+'）\n'+raw);
  const parsed=JSON.parse(raw);
  process.stdout.write(JSON.stringify(template?{requestId:randomUUID(),package:parsed}:parsed,null,2)+'\n');
}

main().catch(error=>{
  console.error(error.message);
  process.exitCode=1;
});
