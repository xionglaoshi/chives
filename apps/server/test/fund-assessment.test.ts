import {it,expect,vi} from 'vitest';
import {planHistorical,planWithFundModel} from '../src/strategies/fund-model.js';
import {summarize} from '../src/settings/style-assessment.js';
import {fundRuleVersions} from '../src/strategies/fund.js';
import type {FundStrategy} from '../src/strategies/catalog.js';
vi.mock('../src/settings/style-assessment.js',()=>({summarize:vi.fn()}));

const spec={id:'owned_fund',botId:'owned_fund',executor:'fscore',cadence:'financial',
  execution:{fixedAllocationPct:10,maxSinglePct:10,maxTotalPct:50,maxPositions:5},
  assessment:{mode:'veto-v1',thesis:'经营改善',entry:'回款改善',invalidation:'应收恶化'}} as FundStrategy;
const input={date:'2025-09-01',positions:[],cash:10000,reserved:[],batch:{index:1,total:1},
  candidates:[{name:'不应包含',code:'600999.SH',round:1,price:12,events:[],volumeRatio:2,gap:0,change:0,
    evidence:{fscore:8,pbSectorPct:0.12,fscoreChecks:{positiveCfo:true}}}]};
const runtime={phase:'close' as const,signal:new AbortController().signal,onRequest:vi.fn(),onReceipt:vi.fn()};
const row={code:'S1',approve:true,evidence:'check.positiveCfo',reason:'回款',risk:'应收',revisit:'下季'};
it('uses identical anonymous evidence for live and historical assessment and rejects fabricated facts',async()=>{
 const stub=vi.mocked(summarize);
 stub.mockResolvedValue({decisions:[row]});
 const a=await planHistorical(null!, 'test',spec,input,runtime);
 const b=await planWithFundModel(null!, 'test',spec,input,runtime);
 expect(a).toEqual(b);
 expect(a[0]?.reason).toContain('positiveCfo=true');
 expect(stub.mock.calls[0]?.slice(2,4)).toEqual(stub.mock.calls[1]?.slice(2,4));
 expect(JSON.stringify(stub.mock.calls[0]?.[2])).not.toMatch(/600999|不应包含|2025/);
 stub.mockResolvedValueOnce({decisions:[{...row,evidence:'invented'}]});
 await expect(planHistorical(null!,'test',spec,input,runtime)).rejects.toThrow('证据');
});
it('versions the investment method without invalidating shared calculations',()=>{
 const first=fundRuleVersions(spec.id,spec);
 const next=fundRuleVersions(spec.id,{...spec,assessment:{...spec.assessment!,entry:'新的条件'}});
 expect(next.version).not.toBe(first.version);
 expect(next.boardVersion).toBe(first.boardVersion);
});
