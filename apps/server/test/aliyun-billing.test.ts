import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {aliyunBalanceRequest,queryAliyunBalance,readAliyunBillingCredential,requireAliyunBillingCredential,writeAliyunBillingCredential} from '../src/settings/aliyun-billing.js';

const fixture={accessKeyId:'fixture-id',accessKeySecret:'fixture-secret',securityToken:'fixture-token'};
afterEach(()=>vi.unstubAllGlobals());

it('signs the fixed POST request with its STS token and empty payload',()=>{
  const result=aliyunBalanceRequest(fixture,new Date('2026-12-07T00:00:00Z'),'fixture');
  expect(result.headers.Authorization).toMatch(/SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-security-token;x-acs-signature-nonce;x-acs-version/);
  expect(result.headers.Authorization).toMatch(/Signature=557079efdb588539e685f6ac4716ab2aa8c7df761ce4507e833b543804bd7636$/);
});

it('reports RAM permission errors and preserves negative balances',async()=>{
  vi.stubGlobal('fetch',vi.fn()
    .mockResolvedValueOnce(Response.json({Success:false,Code:'Forbidden.RAM'},{status:403}))
    .mockResolvedValueOnce(Response.json({Success:true,Data:{AvailableCashAmount:'-0.03',AvailableAmount:'10.00',Currency:'CNY'}})));
  await expect(queryAliyunBalance(fixture)).resolves.toEqual({kind:'unavailable',reason:'ram'});
  await expect(queryAliyunBalance(fixture)).resolves.toEqual({kind:'balance',amounts:[{value:'-0.03',currency:'CNY'}]});
});

it('checks the billing origin and keeps credentials private and scoped to their connection',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-ram-'));
  const base='https://dashscope.aliyuncs.com/compatible-mode/v1';
  try{
    expect(()=>requireAliyunBillingCredential(fixture,'https://dashscope.aliyuncs.com.example.org')).toThrow();
    expect(()=>requireAliyunBillingCredential({accessKeyId:'fixture-id'},base)).toThrow();
    writeAliyunBillingCredential(dir,'one',requireAliyunBillingCredential(fixture,base));
    writeAliyunBillingCredential(dir,'two',{...fixture,accessKeyId:'second-id'});
    expect(statSync(join(dir,'secrets','aliyun-billing.json')).mode&0o777).toBe(0o600);
    expect(readAliyunBillingCredential(dir,'one')).toEqual(fixture);
    writeAliyunBillingCredential(dir,'one');
    expect(readAliyunBillingCredential(dir,'one')).toBeUndefined();
    expect(readAliyunBillingCredential(dir,'two')?.accessKeyId).toBe('second-id');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
