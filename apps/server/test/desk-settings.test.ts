import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect} from 'vitest';
import {Store} from '../src/store/index.js';
import {defaults,parsePreferences,preferenceKey} from '../src/settings/workbench.js';
import {backupPersonal,restorePersonal} from '../src/settings/personal-backup.js';

it('restores user configuration and memory together, rejecting invalid paths before changes',()=>{
 const data=mkdtempSync(join(tmpdir(),'chives-desk-')),store=Store.open(data);
 try{
   mkdirSync(join(data,'bots/example/memory'),{recursive:true});
   const memory=join(data,'bots/example/memory','interest.md');
   writeFileSync(memory,'first');store.settings.set(preferenceKey,parsePreferences({name:'Example',workspaceWrite:false},defaults));
   const snapshot=backupPersonal(data,store);
   writeFileSync(memory,'second');store.settings.set(preferenceKey,defaults);
   expect(()=>restorePersonal(data,store,{...snapshot,files:{...snapshot.files,'../escape':'bad'}})).toThrow();
   expect(readFileSync(memory,'utf8')).toBe('second');
   restorePersonal(data,store,snapshot);
   expect(store.settings.get(preferenceKey)).toEqual({...defaults,name:'Example',workspaceWrite:false});
   expect(readFileSync(memory,'utf8')).toBe('first');
 }finally{store.close();rmSync(data,{recursive:true,force:true});}
});
