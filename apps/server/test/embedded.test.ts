import {it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {embeddedBinary,installEmbedded,manageEmbedded} from '../src/harness/embedded.js';
import {HostDriver} from '../src/harness/host.js';

it('requires confirmation, cleans failed downloads and meters only reported embedded usage',async()=>{
 const data=mkdtempSync(join(tmpdir(),'chives-host-'));
 const host=new HostDriver(data,data,'http://127.0.0.1:8868');
 try{
  host.select('codex');
  let runs=0;
  const fail=async()=>{runs++;throw Error('offline');};
  await expect(installEmbedded(data,false,fail)).rejects.toThrow('确认');
  expect(runs).toBe(0);
  await expect(installEmbedded(data,true,fail)).rejects.toThrow('失败');
  expect(host.selected).toBe('codex');
  expect(embeddedBinary(data)).toBeUndefined();
  await installEmbedded(data,true,async(dir,version)=>{
   const pkg=join(dir,'node_modules/@deepseek-ai/dsh');
   mkdirSync(join(pkg,'lib'),{recursive:true});
   writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'@deepseek-ai/dsh',version,bin:{dsh:'lib/bin.js'}}));
   writeFileSync(join(pkg,'lib/bin.js'),`
    process.stdin.resume();
    if(!process.argv.includes('--json')||!process.argv.includes('test-patch')||!process.env.DSH_HOME.endsWith('embedded-home'))process.exit(2);
    for(const n of [10,17])console.log(JSON.stringify({type:'status',phase:'step_end',usage:{totalTokens:n}}));
    console.log(JSON.stringify({type:'final',text:'ok'}));
   `);
  });
  host.select('dsh');
  await expect(host.run('test','advisor')).rejects.toThrow('配置');
  host.modelRuntime=()=>({patchPath:'test-patch',route:{provider:'chives',model:'local-example'},env:{}});
  expect(await host.run('test','advisor')).toBe('ok');
  const dir=join(data,'billing/receipts');
  expect(JSON.parse(readFileSync(join(dir,readdirSync(dir)[0]!),'utf8').trim().split('\n').at(-1)!)).toMatchObject({tokens:27,model:'local-example'});
  host.select('codex');expect(host.embedded).toBe(false);
  const manage=(op:'test'|'remove',confirm=true)=>manageEmbedded(data,op,confirm,()=>host.probeEmbedded(),()=>{});
  await manage('test');
  expect(host.selected).toBe('codex');
  await expect(manage('remove',false)).rejects.toThrow('确认');
  expect(embeddedBinary(data)).toBeTruthy();
  await manage('remove');
  expect(embeddedBinary(data)).toBeUndefined();
  await expect(manage('test')).rejects.toThrow('未找到');
 }finally{rmSync(data,{recursive:true,force:true});}
});
