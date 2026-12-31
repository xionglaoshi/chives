// One private request on stdin. Do not put strategy text or receipts on a command line.
import { runHostStudio } from './host-studio.js';

process.umask(0o077);
let sent=false;
function reply(value:unknown){
  if(sent)return;
  sent=true;
  process.stdout.write(JSON.stringify(value)+'\n');
}
async function main(){
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of process.stdin){
    size+=chunk.length;
    if(size>1024*1024)throw Error('创建请求过大。');
    chunks.push(chunk);
  }
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('请提供创建请求。');
  const result=await runHostStudio(body,reply);
  reply(result);
}
main().catch(error=>{
  reply({hostError:error instanceof Error?error.message:'宿主创建未完成，请读取原会话。'});
  process.exitCode=1;
});
