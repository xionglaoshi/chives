import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import { AppError } from '../errors.js';
import type { McpDescriptor } from './mcp-connections.js';

type Access = 'oauth' | 'key' | 'free';
type Region = 'US' | 'CN' | 'HK' | 'global';
export interface Provider {
  id: string; publisher: string; description: string; access: Access; regions: Region[]; docs: string;
  urls: string[]; header?: string; query?: string; bearer?: boolean;
}
type PublicProvider = Pick<Provider,'id'|'publisher'|'description'|'access'|'regions'|'docs'> & {name:string;website:string};
const catalog = JSON.parse(readFileSync(resolve(import.meta.dirname,'../../../../config/market-public.json'),'utf8')) as {providers:PublicProvider[];freeSources:{name:string;text:string;website:string;logos?:string[]}[]};
export const {providers:publicProviders,freeSources} = catalog;
const routes:Record<string,Pick<Provider,'urls'|'header'|'query'|'bearer'>>={
  "aiera": {"urls":["https://mcp-pub.aiera.com/"]},
  "alpha-vantage": {"urls":["https://mcp.alphavantage.co/mcp"]},
  "benzinga": {"urls":["https://mcp.benzinga.com/mcp"]},
  "bigdata": {"urls":["https://mcp.bigdata.com/"],"header":"X-API-Key"},
  "chronograph": {"urls":["https://ai.chronograph.pe/mcp"]},
  "coinapi": {"urls":["https://mcp.md.coinapi.io/mcp","https://mcp.indexes.coinapi.io/mcp"],"header":"X-CoinAPI-Key"},
  "coingecko": {"urls":["https://mcp.api.coingecko.com/mcp"]},
  "coinmarketcap": {"urls":["https://mcp.coinmarketcap.com/mcp"],"header":"X-CMC-MCP-API-KEY"},
  "daloopa": {"urls":["https://mcp.daloopa.com/server/mcp"]},
  "eastmoney-miaoxiang": {"urls":["https://mxapi.eastmoney.com/mxds/mcp"],"header":"em_api_key"},
  "eodhd": {"urls":["https://mcpv2.eodhd.dev/v2/mcp"]},
  "factset": {"urls":["https://mcp.factset.com/mcp"]},
  "financial-datasets": {"urls":["https://mcp.financialdatasets.ai/api"],"header":"X-API-KEY"},
  "fmp": {"urls":["https://financialmodelingprep.com/mcp"],"query":"apikey"},
  "gildata": {"urls":["https://api.gildata.com/mcp-servers/aidata-assistant-srv-api"],"query":"token"},
  "hithink-finance": {"urls":["https://fuyao.aicubes.cn/mcp/a-share","https://fuyao.aicubes.cn/mcp/a-share-index","https://fuyao.aicubes.cn/mcp/meta","https://fuyao.aicubes.cn/mcp/fund","https://fuyao.aicubes.cn/mcp/futures","https://fuyao.aicubes.cn/mcp/options"],"header":"X-api-key"},
  "ifind": {"urls":["https://api-mcp.51ifind.com:8643/ds-mcp-servers/hexin-ifind-ds-stock-mcp","https://api-mcp.51ifind.com:8643/ds-mcp-servers/hexin-ifind-ds-fund-mcp","https://api-mcp.51ifind.com:8643/ds-mcp-servers/hexin-ifind-ds-edb-mcp","https://api-mcp.51ifind.com:8643/ds-mcp-servers/hexin-ifind-ds-news-mcp","https://api-mcp.51ifind.com:8643/ds-mcp-servers/hexin-ifind-ds-bond-mcp","https://api-mcp.51ifind.com:8643/ds-mcp-servers/hexin-ifind-ds-global-stock-mcp","https://api-mcp.51ifind.com:8643/ds-mcp-servers/hexin-ifind-ds-index-mcp"],"header":"Authorization"},
  "intrinio": {"urls":["https://intrinio-mcp.intrinio.com/mcp"]},
  "itick": {"urls":["https://api.itick.org/mcp"],"header":"token"},
  "kensho": {"urls":["https://kfinance.kensho.com/integrations/mcp"]},
  "llmquant-data": {"urls":[]},
  "massive": {"urls":["https://mcp.massive.com/"]},
  "moodys": {"urls":["https://api.moodys.com/genai-ready-data/m1/mcp"]},
  "morningstar": {"urls":["https://mcp.morningstar.com/mcp"]},
  "mt-newswires": {"urls":["https://vast-mcp.blueskyapi.com/mtnewswires"]},
  "pitchbook": {"urls":["https://premium.mcp.pitchbook.com/mcp"]},
  "quartr": {"urls":["https://mcp.quartr.com/mcp"]},
  "tipranks": {"urls":["https://mcp.tipranks.com/mcp/"]},
  "trading-economics": {"urls":["https://mcp.tradingeconomics.com"],"header":"Authorization","bearer":true},
  "tushare": {"urls":["https://api.tushare.pro/mcp/token={key}"]},
  "twelve-data": {"urls":["https://mcp.twelvedata.com/mcp"]},
  "wind": {"urls":["https://mcp.wind.com.cn/vserver_stock_data/mcp/","https://mcp.wind.com.cn/vserver_global_stock_data/mcp/","https://mcp.wind.com.cn/vserver_fund_data/mcp/","https://mcp.wind.com.cn/vserver_index_data/mcp/","https://mcp.wind.com.cn/vserver_bond_data/mcp/","https://mcp.wind.com.cn/vserver_financial_docs/mcp/","https://mcp.wind.com.cn/vserver_economic_data/mcp/","https://mcp.wind.com.cn/vserver_analytics_data/mcp/"],"header":"Authorization","bearer":true}
};
export const providers:Provider[]=publicProviders.map(provider=>{
  const route=routes[provider.id];
  if(!route)throw new Error('缺少数据供应商连接配置 '+provider.id);
  return {...provider,...route};
});
export const getProvider = (id:unknown) => providers.find(p=>p.id===id);
export function providerSpecs(p:Provider, input?:unknown):McpDescriptor[] {
  let key=typeof input==='string'?input.trim():'';
  if(p.id==='tushare' && key.startsWith('https://')){
    const match=/^https:\/\/api\.tushare\.pro\/mcp\/token=([a-zA-Z0-9_-]+)$/.exec(key);
    if(!match)throw new AppError(400,'invalid_token_url','请粘贴 Tushare 个人中心提供的 MCP 地址或 Token。');
    key=match[1]!;
  }
  if(p.access==='key' && (!key || key.length>4096 || /[\r\n\0]/.test(key)))throw new AppError(400,'missing_key','请填写供应商的有效密钥。');
  if(p.id==='llmquant-data')return [{type:'stdio',command:'npx',args:['--yes','@llmquant/data-mcp@0.7.1'],env:{LLMQUANT_API_KEY:key}}];
  return p.urls.map(endpoint=>{
    const url=new URL(endpoint.replace('{key}',encodeURIComponent(key)));
    if(p.query)url.searchParams.set(p.query,key);
    return {type:'http',url:url.href,headers:p.header?{[p.header]:p.bearer?'Bearer '+key:key}:{}};
  });
}
