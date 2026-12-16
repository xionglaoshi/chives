export const name = 'chives-fund-manager-guard';
export const inject = ['tools'];

const permitted = new Set([
  'skill',
  'mcp__cn_market__market_quote',
  'mcp__cn_market__market_bars',
  'mcp__cn_market__company_search',
  'mcp__cn_market__market_intraday',
  'mcp__cn_market__market_overview',
  'mcp__cn_market__market_sectors',
  'mcp__cn_market__market_fund_flow',
  'mcp__cn_market__market_limit_pool',
  'mcp__cn_market__news',
  'mcp__cn_market__company_financials',
  'mcp__cn_market__company_announcements',
  'mcp__cn_market__company_profile',
  'mcp__cn_market__policy_events',
  'mcp__bot_assets__remember',
  'mcp__bot_assets__recall_memory',
  'mcp__strategy__strategy_list',
  'mcp__strategy__strategy_pools',
  'mcp__strategy__strategy_round',
  'mcp__strategy__strategy_events',
  'mcp__strategy__strategy_levels',
  'mcp__strategy__strategy_backtest_result',
  'mcp__bot_assets__read_user_attributes',
  'mcp__bot_assets__find_user_memory',
  'mcp__bot_assets__portfolio_snapshot',
  'mcp__bot_assets__user_watchlist',
  'mcp__bot_assets__propose_user_attribute',
  'mcp__bot_assets__propose_customer_note',
  'mcp__bot_assets__preview_holdings_additions',
  'mcp__bot_assets__handoff_request',
]);

export function apply(ctx) {
  ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) =>
    permitted.has(exec?.name) ? next() :
      { kind: 'deny', reason: '基金经理使用只读查询和转交工具。模拟交易由专属策略引擎执行。' },
  { prepend: true }));
}
