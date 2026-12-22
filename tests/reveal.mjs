import assert from 'node:assert/strict';
import {revealInFinder,openInFinder} from '../apps/server/dist/deliverables/reveal.js';
for(const [platform,folder,exe] of [
  ['darwin','/tmp/中文 & files','open'],['linux','/tmp/中文 & files','xdg-open'],
  ['win32','C:\\用户\\中文 & files','explorer.exe']]){
 const called=[];
 const opts={platform,exec:(name,args,cb)=>{called.push([name,args]);cb(null);}};
 const path=folder+(platform==='win32'?'\\':'/')+'a,1.txt';
 await openInFinder(folder,opts);
 await revealInFinder(path,opts);
 assert.deepEqual(called,[[exe,[folder]],[exe,platform==='darwin'?['-R',path]:[folder]]]);
 await assert.rejects(openInFinder('relative',opts));
 await assert.rejects(openInFinder(folder,{platform,exec:(_name,_args,cb)=>cb(Error('no desktop'))}),/文件管理器/);
 assert.equal(called.length,2);
}
console.log('3 platform command contracts passed');
