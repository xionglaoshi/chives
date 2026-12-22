import './legacy-version-fixture.js';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {KernelManager} from '../src/harness/kernel-manager.js';
let dir:string,file:string;
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'chives-kernel-'));file=join(dir,'harness/dsh/version');mkdirSync(join(dir,'harness/dsh'),{recursive:true});writeFileSync(file,'0.1.0\n');});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
it('checks upstream without switching; installs only after manual request and retains the recommended version',async()=>{
 const verify=vi.fn(async()=>{}),reload=vi.fn(async()=>{}),kernel=new KernelManager(dir,reload,async()=>'0.2.9',verify);
 const recommended=kernel.snapshot().recommended;
 await kernel.check();expect(kernel.snapshot()).toMatchObject({current:'0.1.0',latest:'0.2.9',available:true,recommended});expect(verify).not.toHaveBeenCalled();
 await kernel.upgrade('0.2.9');expect(readFileSync(file,'utf8').trim()).toBe('0.2.9');expect(verify).toHaveBeenCalledWith('0.2.9');expect(reload).toHaveBeenCalledOnce();expect(kernel.snapshot().recommended).toBe(recommended);
});
it('retains the previous kernel on verification or reload failure',async()=>{
 for(const failure of ['verify','reload']){
 const fail=async()=>{throw Error('fixture');};const kernel=new KernelManager(dir,failure==='reload'?fail:async()=>{},async()=>'0.3.0',failure==='verify'?fail:async()=>{});
 await kernel.check();await expect(kernel.upgrade('0.3.0')).rejects.toThrow();expect(kernel.snapshot().current).toBe('0.1.0');
 }
});
