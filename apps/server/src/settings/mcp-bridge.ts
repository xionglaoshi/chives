import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {findEnabled} from './mcp-connections.js';
import {connect} from './mcp-client.js';

import {savedLogin} from './provider-oauth.js';

const [data,id,channel='0',revision,grantEpoch]=process.argv.slice(2);
if(!data||!id)throw Error('Missing connection');
const server=new Server({name:'chives-research',version:'1'},{capabilities:{tools:{}}});
let upstream:ReturnType<typeof connect>|undefined;
function currentEntry(){
  const current=findEnabled(data!,id!);
  if(!revision||!current||current.revision!==revision||(current.grantEpoch??'initial')!==grantEpoch)throw Error('连接已变更，请开始新的 Bot 任务。');
  return current;
}
function remote(){
  const current=currentEntry();
  const spec=[current.spec,...current.extra??[]][Number(channel)];
  if(!spec)throw Error('此数据接口已移除。');
  return upstream??=connect(spec,current.oauthId?savedLogin(data!,current.oauthId):undefined).catch(e=>{upstream=undefined;throw e;});
}
server.setRequestHandler(ListToolsRequestSchema,async request=>{
  const client=await remote();
  currentEntry();
  const result=await client.listTools(request.params??{});
  currentEntry();
  return result;
});
server.setRequestHandler(CallToolRequestSchema,async (request,ctx)=>{
  const client=await remote();
  currentEntry();
  const result=await client.callTool(request.params,undefined,{signal:ctx.signal});
  currentEntry();
  return result;
});
server.onclose=()=>{void upstream?.then(c=>c.close()).catch(()=>{});};
// A parent finishing a task closes stdin. Release the upstream process on EOF
// instead of keeping it alive until the parent's forced shutdown timeout.
process.stdin.once('end',()=>{void server.close().catch(()=>{});});
await server.connect(new StdioServerTransport());
