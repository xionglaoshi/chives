import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {existingFund as installFundPackage} from './existing-fund.js';
import { fundPackageDigest, fundPackageSchema } from '../../src/bots/fund-package.js';
import { fundInstallationRoot } from '../../src/bots/fund-paths.js';
import { Store } from '../../src/store/index.js';
import { fundCatalog, fundRuleTemplate } from '../../src/strategies/catalog.js';

export function installWaveFund(dataDir:string,repo:string){
  Store.open(dataDir).close();
  const template=fundCatalog(repo).find(spec=>spec.botId==='wave_fund');
  if(!template)throw Error('测试缺少主升浪规则范本');
  const strategy=fundRuleTemplate(template);
  const pkg=fundPackageSchema.parse({format:1,id:strategy.botId,name:strategy.name,
      release:'1.0.0',portrait:'woman-20',strategy,
      introduction:'我关注首板后回调企稳的股票，试图赚突破整理区后趋势延续的钱。我在收盘信号确认启动或达到整理轮次的买入优先级后才考虑买入。跌破十日均线达到退出条件或移出主升浪池时，我按规则卖出并复盘。',
      persona:strategy.persona,duties:'独立经营模拟账户。',review:'复核当日策略信号与实际成交。',
    guide:readFileSync(new URL('../../../../docs/strategy/guides/zhushenglang.md',import.meta.url),'utf8')});
  const source={id:pkg.id,publisherId:'chives',release:pkg.release,digest:fundPackageDigest(pkg)};
  installFundPackage({requestId:randomUUID(),package:pkg},{installationRoot:fundInstallationRoot(dataDir),repoRoot:repo,
    now:new Date(),ownerId:null,reservedIds:[],reservedNames:[],provenance:{origin:source,parent:source}});
}
