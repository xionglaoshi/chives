import {it,expect} from 'vitest';
import {blindDecision} from '../src/strategies/fund-model.js';

it('sends an anonymous historical allocation without dates, symbols, names, price anchors or evidence text',()=>{
 const code='600000.SH',date='2024-05-23',name='某公司';
 const result=blindDecision({date,cash:50000,batch:{index:1,total:1},
   positions:[{code,name,shares:200,cost:2300,close:10,bought:date,factor:1,trend:'持仓'}],
   candidates:[{code,name,price:103.22,events:[],round:1,change:.03,gap:null,volumeRatio:2,
     evidence:{factor:.84,adjusted:89,anchor:85},entryChecks:[{stage:'买入',label:name,actual:code,passed:true,threshold:null}]}],
   reserved:[{code,budget:100,reason:date}]});
 const wire=JSON.stringify(result);
 for(const field of [code,date,name,'103.22','adjusted','factor','bought'])expect(wire).not.toContain(field);
 expect(result.candidates[0]?.code).toBe('S1');
 expect(result.positions[0]?.code).toBe('S1');
 expect(result.reserved[0]?.code).toBe('S1');
});
