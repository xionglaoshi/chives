import {expect,it} from 'vitest';
import {modelLimit,type Row} from '../src/components/automationBudget';

it('distinguishes global pause, disabled calls and daily or monthly exhaustion',()=>{
  const row:Row={bot:'*',name:'全部 Bot',budget:{enabled:true,dailyCalls:null,monthlyCalls:null},calls:{daily:2,monthly:8}};
  expect(modelLimit(row)).toBe('');
  row.budget.dailyCalls=2;
  expect(modelLimit(row)).toContain('全部 Bot 已用完今日');
  row.bot='demo';
  row.budget.monthlyCalls=8;
  expect(modelLimit(row)).toContain('该 Bot 已用完本月');
  row.budget.dailyCalls=0;
  expect(modelLimit(row)).toContain('上限为 0');
  row.budget.enabled=false;
  expect(modelLimit(row)).toContain('已暂停');
});
