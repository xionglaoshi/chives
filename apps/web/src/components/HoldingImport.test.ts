import {expect,it} from 'vitest';
import {readHoldings} from './HoldingImport';

it('retains leading zeros and parses spreadsheets with a header or plain delimited rows',()=>{
 expect(readHoldings('\uFEFF证券代码\t证券简称\t数量\t成本价\r\n000001\t平安银行\t200\t11.10\r\n600519.sh，贵州茅台，100，1200.25')).toEqual([
  {code:'000001',name:'平安银行',qty:200,cost_price:11.1},
  {code:'600519.SH',name:'贵州茅台',qty:100,cost_price:1200.25}
 ]);
});
it.each(['','000001,平安银行,1,1\n000001,平安银行,1,1','1,平安银行,1,1','000001,,1,1','000001,平安银行,0,1','000001,平安银行,1,-2',
 '000001,平安银行,2,1,000','000001,平安银行,=2+3,4','000001,平安银行,1,1e6',
 '000001,平安银行,1,1\n'.repeat(101)])('rejects incomplete, ambiguous or excessive input %#',text=>{
 expect(()=>readHoldings(text)).toThrow();
});
