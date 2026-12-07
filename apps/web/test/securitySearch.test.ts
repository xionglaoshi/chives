import {describe,expect,it,vi} from 'vitest';
import {indexSecurities,searchSecurities} from '../src/components/securitySearch';
import {securityLabel} from '../src/components/securityLabel';
import {desk} from '../src/components/deskApi';

const entries=indexSecurities({
 '002183.SZ':'怡 亚 通',
 '600123.SH':'兰花科创',
 '000333.SZ':'美的集团',
 '000333.OF':'示例基金',
 '600519.SH':'贵州茅台',
});

describe('local security search',()=>{
 it.each(['002183','002183.sz','sz002183','悦亚通','怡亚通','怡 亚 通','YYT','yyt','YyT','怡亚同','怡通亚'])('finds the three-character security for %s',query=>{
  const {matches}=searchSecurities(entries,query);
  expect(matches[0]).toMatchObject({code:'002183.SZ',name:'怡 亚 通'});
  expect(securityLabel(matches[0]!)).toBe('怡亚通 · 002183.SZ');
 });

 it('requires choosing an exchange when the code is ambiguous and retains the fund in holdings',()=>{
  const holdings=searchSecurities(entries,'000333');
  expect(holdings.matches.map(row=>row.code)).toEqual(['000333.OF','000333.SZ']);
  expect(holdings.exact).toBeNull();
  const watched=searchSecurities(entries,'000333',{exchangeOnly:true});
  expect(watched.exact?.code).toBe('000333.SZ');
 });

 it('offers a corrected name without treating it as a confirmed selection',()=>{
  expect(searchSecurities(entries,'怡亚同').exact).toBeNull();
  expect(searchSecurities(entries,'怡亚通').exact?.code).toBe('002183.SZ');
  expect(searchSecurities(entries,'不存在的证券').matches).toEqual([]);
 });

 it('reports an uncertain add result when the response body is empty',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:200})));
  try{
   await expect(desk('watchlist','POST',{action:'add',code:'002183.SZ'})).rejects.toThrow('请刷新确认是否已生效');
  }finally{vi.unstubAllGlobals();}
 });
});
