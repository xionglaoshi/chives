export const workbenchTools = {
  ideas: '验证想法',
  meeting: '开始会议',
  market: '动态看板',
  holdings: '用户持仓',
  watchlist: '自选股',
  trends: '机会榜单',
  surge: '主升浪',
  data: '数据接入',
  portrait: '用户画像',
 } as const;
export type WorkbenchTool = keyof typeof workbenchTools;
export const defaultWorkbenchTool = 'trends';
export type AppRoute =
  | { name: 'workspace'; tool: WorkbenchTool }
  | { name: 'overview'; market?: boolean; detail?: string }
  | { name: 'settings' }
  | { name: 'profile'; botId: string; view?: 'data' | 'tools' }
  | { name: 'conversation'; botId: string | null };

// Startup and every part of the wordmark use this same destination.
export const defaultEntry:AppRoute = {name:'overview',market:true};

export const retiredRoutes: Record<string, string> = { operator: 'advisor', emma:'advisor', noah:'advisor', jerry:'advisor', trader:'advisor', luna:'advisor', ceo:'advisor', mmo:'advisor', cio:'advisor', analyst:'advisor', cef:'advisor', hqr:'advisor', cro:'advisor' };

function decode(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value);
    return decoded === '' ? null : Object.hasOwn(retiredRoutes,decoded) ? retiredRoutes[decoded]! : decoded;
  } catch {
    return null;
  }
}

/** Parses `#/bots`, `#/settings`, `#/bot/<id>`, and `#/bot/<id>/profile`. */
export function readRoute(hash: string): AppRoute {
  if (hash === '' || hash === '#' || hash === '#/') return defaultEntry;
  if (/^#\/workspace\/surge\/?(?:\?|$)/.test(hash)) return {name:'workspace',tool:'surge'};
  if (hash === '#/workspace/strategies' || hash === '#/workspace/strategies/') return {name:'overview',market:true};
  const tool = hash.replace(/^#\/workspace\//, '').split('?')[0]??'';
  if (hash.startsWith('#/workspace/') && Object.hasOwn(workbenchTools,tool)) return {name:'workspace',tool:tool as WorkbenchTool};
  if(hash==='#/bots/market'||hash.startsWith('#/bots/market/')){
    const detail=decode(hash.slice('#/bots/market/'.length));
    return {name:'overview',market:true,...(detail?{detail}:{})};
  }
  if (hash === '#/bots' || hash === '#/bots/') return { name: 'overview' };
  if (hash === '#/settings' || hash === '#/settings/' || hash.startsWith('#/settings?tab=')) return { name: 'settings' };
  if (!hash.startsWith('#/bot/')) return { name: 'conversation', botId: null };
  const [rest = '', query = ''] = hash.slice('#/bot/'.length).split('?', 2);
  const view = new URLSearchParams(query).get('view');
  const slash = rest.indexOf('/');
  if (slash < 0) {
    return { name: 'conversation', botId: decode(rest) };
  }
  const botId = decode(rest.slice(0, slash));
  if (botId === null) return { name: 'conversation', botId: null };
  return rest.slice(slash) === '/profile'
    ? { name: 'profile', botId, ...(view === 'data' || view === 'tools' ? {view} : {}) }
    : { name: 'conversation', botId };
}

export function routeHash(route: AppRoute): string {
  if (route.name === 'workspace') return '#/workspace/'+route.tool;
  if (route.name === 'overview') return '#/bots'+(route.market?'/market'+(route.detail?'/'+encodeURIComponent(route.detail):''):'');
  if (route.name === 'settings') return '#/settings';
  if (route.name === 'profile') return `#/bot/${encodeURIComponent(route.botId)}/profile${route.view ? '?view=' + route.view : ''}`;
  return route.botId === null ? '#/' : `#/bot/${encodeURIComponent(route.botId)}`;
}

export function conversationHash(botId: string): string {
  return routeHash({ name: 'conversation', botId });
}

export function profileHash(botId: string): string {
  return routeHash({ name: 'profile', botId });
}

export function settingsHash(): string {
  return '#/settings';
}

export function routeKey(route: AppRoute): string {
  return route.name === 'conversation' && route.botId === null
    ? 'conversation'
    : routeHash(route);
}
