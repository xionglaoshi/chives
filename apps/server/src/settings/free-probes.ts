import {callGateway,GatewayError,type GatewayOptions} from '../dashboard/gateway.js';

// Only fixed public samples. Never forward user input or a provider secret.
const samples:Record<string,Record<string,unknown>>={
  "上海证券交易所": {"adapter": "sse"},
  "深圳证券交易所": {"adapter": "szse"},
  "香港交易所 · 披露易": {"adapter": "hkex"},
  "巨潮资讯": {"adapter": "cninfo"},
  "财联社": {"adapter": "cls"},
  "新浪财经": {"adapter": "sina"},
  "腾讯财经": {"adapter": "tencent"},
  "东方财富": {"adapter": "eastmoney"},
  "中证指数": {"adapter": "csi"},
  "同花顺公开数据": {"adapter": "ths"},
  "百度股市通": {"adapter": "baidu"},
  "乐咕乐股": {"adapter": "legu"},
  "北京证券交易所": {"dataset": "bse_codes", "limit": 2},
  "国内期货交易所": {"dataset": "cn_futures_daily", "limit": 2, "market": "SHFE", "code": "CU", "date": "2025-04-03"},
  "上海黄金交易所": {"dataset": "sge_gold", "limit": 2, "code": "Au99.99"},
  "美国 SEC · EDGAR": {"dataset": "sec_filings", "limit": 2, "code": "320193"},
  "美国商品期货交易委员会 CFTC": {"dataset": "cftc_positions", "limit": 2, "code": "067651"},
  "中国国家统计局": {"dataset": "cn_property_activity", "limit": 2},
  "世界银行": {"dataset": "world_bank_wdi", "limit": 2, "code": "NY.GDP.MKTP.CD", "market": "CHN"},
  "美联储": {"dataset": "fred", "limit": 2, "code": "DGS10"},
  "纽约联邦储备银行": {"dataset": "us_sofr", "limit": 2},
  "香港金融管理局": {"dataset": "hk_hibor", "limit": 2},
  "欧洲中央银行": {"dataset": "ecb_fx", "limit": 2, "code": "USD"},
  "国际清算银行 BIS": {"dataset": "bis_house_prices", "limit": 2, "code": "HK"},
  "经济合作与发展组织 OECD": {"dataset": "oecd_house_prices", "limit": 2, "code": "USA"},
  "欧盟统计局": {"dataset": "eurostat_hicp", "limit": 2},
  "美国劳工统计局 BLS": {"dataset": "us_cpi", "limit": 2},
  "美国人口普查局": {"dataset": "us_housing_starts", "limit": 2},
  "美国能源信息署 EIA": {"dataset": "eia_petroleum", "limit": 2, "code": "WTI"},
  "美国联邦住房金融局 FHFA": {"dataset": "us_house_prices", "limit": 2, "code": "USA"},
  "美国财政部": {"dataset": "us_treasury_curve", "limit": 2},
  "香港差饷物业估价署": {"dataset": "hk_retail_property", "limit": 2},
  "Yahoo Finance": {"dataset": "yahoo_daily", "limit": 2, "code": "AAPL"},
  "通达信盘后数据": {"dataset": "cn_stock_eod", "limit": 2, "code": "600519.SH", "date": "2025-04-03"},
  "雪球": {"dataset": "xueqiu", "limit": 2, "code": "贵州茅台"},
  "知乎": {"dataset": "zhihu", "limit": 2, "code": "半导体"},
};
export const freeProbes=Object.keys(samples);

export async function probeFree(options:GatewayOptions,source:string){
  if(!Object.hasOwn(samples,source))throw Error('未知的公开样本');
  const args=samples[source]!;
  try{
    if(args.adapter){
      const response=await callGateway<{count?:number}>(options,'free_adapter_probe',args);
      const count=response.data?.count;
      if(typeof count!=='number'||!Number.isSafeInteger(count)||count<=0)
        return {state:'empty',message:'没有取得有效记录'};
      return {state:response.stale?'stale':response.status,count,asOf:response.as_of.slice(0,35)};
    }
    const response=await callGateway<{rows?:unknown[]}>(options,'public_market_data',args);
    const rows=response.data?.rows;
    if(!Array.isArray(rows)||!rows.length||!rows.every(r=>r&&typeof r==='object'&&Object.keys(r).length))
      return {state:'empty',message:'没有取得有效记录'};
    return {state:response.stale?'stale':response.status,count:rows.length,asOf:response.as_of.slice(0,35)};
  }catch(e){
    const reason=e instanceof GatewayError?e.message:'';
    const message=reason.includes('TLS')?'TLS 连接失败，请检查网络、代理或证书':
      reason.includes('超时')?'上游请求超时':reason.includes('代理')?'代理连接失败':
      reason.includes('格式')?'暂时无法解析返回内容':reason.includes('网关')?'本地网关暂不可用':
      reason.includes('429')?'请求频率受限，请稍后重试':'本次查询未取得样本，请稍后重试';
    return {state:'failed',message};
  }
}
