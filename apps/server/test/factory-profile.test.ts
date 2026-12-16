import {officialFixtureBots} from './support.js';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createApp} from '../src/app.js';
import {UserArchive} from '../src/settings/user-archive.js';
import {listen,repoRoot,testConfig} from './support.js';

it('starts with no personal profile, positions, watchlist, memory, or assigned attributes',async()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-factory-'));
  const data=join(root,'user-data');
  new UserArchive(data,repoRoot).initialize();
  const app=createApp({config:{...testConfig(data),botsDir:officialFixtureBots()},startSchedulers:false});
  try{
    const base=await listen(app.server);
    async function read(path:string){
      const response=await fetch(base+'/api/settings/desk/'+path,{headers:{'X-Chives-Kernel-Manager':'local'}});
      expect(response.status).toBe(200);
      return response.json();
    }
    const profile=await read('assessment');
    expect(profile.result).toBeNull();
    expect(profile).not.toHaveProperty('sample');
    expect(await read('watchlist')).toEqual([]);
    const positions=JSON.parse(readFileSync(join(data,'profile/finance-portfolio.json'),'utf8'));
    expect(positions.positions).toEqual([]);
    const user=join(data,'user');
    const attrs=JSON.parse(readFileSync(join(user,'attributes/values.json'),'utf8'));
    expect(Object.values(attrs)).toHaveLength(37);
    expect(Object.values(attrs).every(value=>value===null)).toBe(true);
    expect(readFileSync(join(user,'recent-memory.md'),'utf8').trim()).toBe('');
    expect(readdirSync(join(user,'wiki'),{recursive:true}).filter(path=>String(path).endsWith('.md'))).toEqual([]);
  }finally{
    await app.close();
    rmSync(root,{recursive:true,force:true});
  }
});
