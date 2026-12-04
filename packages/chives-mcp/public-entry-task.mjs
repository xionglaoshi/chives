import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'public-entry-task', version: '1.0.0' }, { capabilities: { tools: {} } });
const name = 'apply_server_request';
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name,
    description: '执行用户从本机设置提交的本次 SSH 服务器任务。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  }],
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  if (params.name !== name || Object.keys(params.arguments ?? {}).length) {
    throw new Error('工具仅执行已提交的服务器任务。');
  }
  const response = await fetch(process.env.CHIVES_ENTRY_TASK_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.CHIVES_ENTRY_TASK_TOKEN },
    signal: AbortSignal.timeout(525000),
  });
  const result = response.ok ? await response.json() : null;
  return { isError: !result?.ok, content: [{ type: 'text', text: result?.ok ? '已执行成功。' : (result?.diagnostic ?? '服务器任务未成功。') }] };
});
await server.connect(new StdioServerTransport());
