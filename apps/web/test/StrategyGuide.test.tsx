import {cleanup,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import catalog from '../../../config/fund-strategies.json';
import titles from '../../../docs/strategy/guides/titles.json';
import {StrategyGuide} from '../src/components/StrategyGuide';
import charts from '../src/components/strategy-guide-charts.json';

const files=import.meta.glob<string>('../../../docs/strategy/guides/*.md',{
  query:'?raw',import:'default',eager:true,
});

afterEach(cleanup);

it('provides a complete beginner guide for every official strategy',()=>{
  expect(Object.keys(files).sort()).toEqual(
    catalog.map(({id})=>'../../../docs/strategy/guides/'+id+'.md').sort(),
  );
  expect(Object.keys(titles).sort()).toEqual(catalog.map(({id})=>id).sort());
  const strategyTitles:Record<string,string>=titles;
  for(const [file,body] of Object.entries(files)){
    const id=file.split('/').at(-1)?.replace(/\.md$/,'')??'';
    expect(body.startsWith('# '+strategyTitles[id]+'\n'),file).toBe(true);
    expect(body.match(/\p{Script=Han}/gu)?.length,file).toBeGreaterThanOrEqual(2000);
    expect([...body.matchAll(/^## (.+)$/gm)].map(match=>match[1]),file).toEqual([
      '选股和交易逻辑','计算口径','策略原理','历史沿革','案例 · 规则示意','参考来源',
    ]);
    expect(body.match(/^\| --- \| --- \| --- \|$/gm),file).toHaveLength(2);
    expect(body,file).toContain('以下均为虚构数字');
    expect(body,file).not.toMatch(/\bBot\b|#\/bots/);
    for(const {name, id:botStrategy} of catalog){
      if(botStrategy!=='zhushenglang'&&botStrategy!=='earnings')expect(body,file).not.toContain(name);
    }
  }
  for(const [id,chart] of Object.entries(charts)){
    expect(catalog.some(strategy=>strategy.id===id),id).toBe(true);
    expect(chart.values.length,id).toBeGreaterThan(1);
    expect(chart.values.every(({value})=>Number.isFinite(value)&&value>0),id).toBe(true);
  }
});

it('loads an independent strategy guide with chapter navigation, an example chart and sources',async()=>{
  render(<StrategyGuide id="quality" title={titles.quality} close={()=>{}}/>);
  await screen.findByRole('heading',{name:'案例 · 规则示意'});
  const directory=screen.getByRole('navigation',{name:'策略详解目录'});
  expect(within(directory).getAllByRole('button')).toHaveLength(6);
  expect(screen.getAllByRole('table')).toHaveLength(2);
  expect(screen.getByRole('figure').textContent).toContain('五年加权净资产收益率');
  expect(screen.getByRole('heading',{name:'参考来源',exact:true})).toBeTruthy();
  expect(screen.queryByRole('link',{name:/Bot/})).toBeNull();
});
