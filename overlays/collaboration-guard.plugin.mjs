// Delegated sessions have a dedicated process. Unknown tools fail closed.
export const name = 'chives-collaboration-guard';
export const inject = ['tools'];
export function allowed(tool) {
  if (tool === 'skill') return true;
  const [, server, action] = /^mcp__(\w+?)__(\w+)$/.exec(tool) ?? [];
  if (server === 'chives') return ['delegate','delegate_wait','collaboration_review'].includes(action);
  if (server === 'strategy') return /^strategy_(list|pools|detail|history|stock|backtest|query|signals|snapshot|rounds)$/.test(action);
  if (!['cn_market','cn_extra','cn_data','cn_research','tavily','yahoo_finance','firecrawl','scrape','fmp','openbb'].includes(server)) return false;
  return !/(?:^|_)(?:set|create|send|publish|delete|save|write|update|subscribe|order|transfer|execute|upload|export|run|sync|import)(?:_|$)/i.test(action);
}
export function apply(ctx) {
  ctx.effect(()=>ctx.on('tools/pre-execute',async (exec,next)=>allowed(exec?.name)?next():
    {kind:'deny',reason:'协助会话仅限已授权的只读研究工具。'}, {prepend:true}));
}
