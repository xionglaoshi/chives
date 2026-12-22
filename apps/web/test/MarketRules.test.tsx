import {render,screen} from '@testing-library/react';
import {expect,it} from 'vitest';
import {MarketRules} from '../src/components/MarketRules';
import {trendPackage} from '../src/components/trendPackage';

it('uses the selected rule even when an author kept the initial description',()=>{
  const {strategy}=trendPackage('逐浪者',17,8,26,'abc12345');
  const {rerender}=render(<MarketRules strategy={strategy}/>);
  expect(screen.getByText(/此前 17 日最高价/)).toBeTruthy();
  const mechanical={...strategy.mechanical,version:'v2',maxHoldingSessions:9,
    rank:{metric:'activity',order:'ascending'},
    buy:[{left:'close',op:'gt',right:'prior',multiplier:1.1},{left:'close',op:'gte',right:12}],
    metrics:{...strategy.mechanical.metrics,prior:{kind:'prior_high',sessions:21,lag:2}}};
  rerender(<MarketRules strategy={{...strategy,cadence:'weekly',mechanical}}/>);
  expect(screen.queryByText(/此前 17 日最高价/)).toBeNull();
  expect(screen.getByText(/此前 21 日最高价（回看 2 日前的值） × 1.1，且收盘价 ≥ 12/)).toBeTruthy();
  expect(screen.getByText(/每周最后一个交易日.*从低到高/)).toBeTruthy();
  expect(screen.getByText(/9 个交易日/)).toBeTruthy();
  rerender(<MarketRules strategy={{mechanical:{...mechanical,rank:null},cadence:'weekly'}}/>);
  expect(screen.getByRole('status').textContent).toContain('无法核对');
});

it('distinguishes the two votes, veto, component weights and native values',()=>{
  const {strategy}=trendPackage('逐浪者',17,8,26,'abc12345');
  const parameters={minimumEntryVolumeRatio:1.4,minimumTrendScore:61};
  const composite={version:'v3',components:[
    {id:'trend',label:'突破',weight:60,cadence:'weekly',validSessions:3,rule:strategy.mechanical},
    {id:'wave',label:'主升浪',weight:40,cadence:'daily',source:{executor:'zhushenglang',version:'v1',parameters}}],
    buy:{mode:'weighted',points:70,matches:2},sell:{mode:'confirmation',primary:'trend',matches:1},veto:['wave']};
  const {rerender}=render(<MarketRules strategy={{cadence:'daily',composite}}/>);
  expect(screen.getByText(/至少 2 项满足，且合计至少 70 分/)).toBeTruthy();
  expect(screen.getByText(/突破（trend） 必须满足/)).toBeTruthy();
  expect(screen.getByText(/可单独触发退出.*主升浪/)).toBeTruthy();
  expect(screen.getByText(/有效期.*3 个交易日/)).toBeTruthy();
  expect(screen.getByText(/最低趋势评分.*61/)).toBeTruthy();
  expect(screen.queryByText(/最长持仓/)).toBeNull();
  rerender(<MarketRules strategy={{cadence:'daily',executor:'zhushenglang',nativeParameters:parameters}}/>);
  expect(screen.getByText(/最低五日量比.*1.4/)).toBeTruthy();
  rerender(<MarketRules strategy={{cadence:'financial',executor:'zhushenglang',nativeParameters:parameters}}/>);
  expect(screen.getByRole('status').textContent).toContain('无法核对');
  rerender(<MarketRules strategy={{cadence:'daily',composite:{...composite,veto:['unknown']}}}/>);
  expect(screen.getByRole('status').textContent).toContain('无法核对');
  rerender(<MarketRules strategy={{cadence:'daily',executor:'zhushenglang',nativeParameters:{...parameters,minimumTrendScore:200}}}/>);
  expect(screen.getByRole('status').textContent).toContain('无法核对');
});
