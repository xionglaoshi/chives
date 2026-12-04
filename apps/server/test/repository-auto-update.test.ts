import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {Store} from '../src/store/index.js';
import {Updates} from '../src/settings/updates.js';
import {checkDailyUpdates} from '../src/settings/daily-updates.js';
import {preferenceKey} from '../src/settings/workbench.js';

it('actually launches a whole-repository install from the scheduler and the manual action',async()=>{
 const tmp=mkdtempSync(join(tmpdir(),'chives-repo-scheduler-'));
 const repo=fileURLToPath(new URL('../../../',import.meta.url)),origin=join(tmp,'origin'),client=join(tmp,'client'),store=Store.open(join(tmp,'user-data'));
 const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@localhost',...args],{cwd,stdio:'ignore'});
 const put=(p:string,text:string)=>{mkdirSync(dirname(p),{recursive:true});writeFileSync(p,text);};
 const original=process.env.CALENDAR_PYTHON;
 try{
  process.env.CALENDAR_PYTHON=join(repo,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python');
  put(join(origin,'docs/guide.md'),'one');git(origin,'init','-b','main');git(origin,'add','.');git(origin,'commit','-m','initial');git(tmp,'clone',origin,client);
  git(client,'config','url.'+origin+'.insteadOf','https://github.com/xionglaoshi/chives.git');
  // Run the shipped worker. Replace only activation so a test can never restart the real Mac workbench.
  put(join(client,'scripts/repository_update.py'),'import runpy,sys,json\nfrom pathlib import Path\nm=runpy.run_path('+JSON.stringify(join(repo,'scripts/repository_update.py'))+')\nm["main"].__globals__["git_build"]=lambda root,changes:(root/"runtime/activated").write_text("ok")\nprint(json.dumps(m["main"](Path(sys.argv[1]),sys.argv[2])))\n');
  const updates=new Updates(client);put(join(client,'user-data/private.txt'),'private');
  const publish=(v:string)=>{put(join(origin,'docs/guide.md'),v);git(origin,'add','.');git(origin,'commit','-m',v);};
  const done=async()=>{for(let n=0;n<200&&updates.job().state==='installing';n++)await new Promise(r=>setTimeout(r,50));expect(updates.job().state).toBe('done');};
  publish('two');await checkDailyUpdates(store,updates,new Date(),()=>{});expect(readFileSync(join(client,'docs/guide.md'),'utf8')).toBe('one');
  store.settings.set(preferenceKey,{autoUpdateOnCheck:true});await checkDailyUpdates(store,updates,new Date(),()=>{});await done();expect(readFileSync(join(client,'docs/guide.md'),'utf8')).toBe('two');
  store.settings.set(preferenceKey,{autoUpdateOnCheck:false});publish('three');await updates.applyLatest();await done();expect(readFileSync(join(client,'docs/guide.md'),'utf8')).toBe('three');
  expect(existsSync(join(client,'runtime/activated'))).toBe(true);expect(readFileSync(join(client,'user-data/private.txt'),'utf8')).toBe('private');
 }finally{if(original===undefined)delete process.env.CALENDAR_PYTHON;else process.env.CALENDAR_PYTHON=original;store.close();rmSync(tmp,{recursive:true,force:true});}
},30000);
