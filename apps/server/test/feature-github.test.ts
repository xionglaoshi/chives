import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {digest,featureDataService} from '../src/dashboard/feature-data.js';
import {archiveSource,featureUpdate,type FeatureSource} from '../src/settings/feature-updates.js';

let root:string;
beforeEach(()=>{root=mkdtempSync(join(tmpdir(),'chives-features-'));});
afterEach(()=>{vi.unstubAllGlobals();rmSync(root,{recursive:true,force:true});});
const code='600001.SH',other='600002.SH',file='stocks/'+code+'.json';
function save(path:string,bytes:string|Buffer){mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);}
function publication(dir:string,stocks:Record<string,Record<string,unknown>>){
  const files=Object.entries(stocks).map(([code,o])=>{
    const path='stocks/'+code+'.json',b=Buffer.from(JSON.stringify({code,...o})+'\n');
    save(join(dir,path),b);return {path,sha256:digest(b)};
  });
  save(join(dir,'catalog.json'),JSON.stringify({schema:2,publishedAt:'2026-12-04',files}));
}
function remote(dir:string):FeatureSource{return {revision:'a'.repeat(40),file:async p=>existsSync(join(dir,p))?readFileSync(join(dir,p)):null};}
it('reads installed and local-only data offline; ignores old server cache and never supplies a legacy valuation',async()=>{
  const fetch=vi.fn(()=>{throw Error('unexpected network');});vi.stubGlobal('fetch',fetch);
  const bundled=join(root,'featured-data'),local=join(root,'public-data/featured-local');
  publication(local,{[code]:{strategy:'本地'},[other]:{strategy:'独有'}});
  publication(join(root,'public-data/chives-cache'),{[other]:{strategy:'旧服务器'}});
  publication(bundled,{[code]:{strategy:'正式',valuation:{low:1,high:100,score:5}}});
  const data=await featureDataService({bundled,local}).read(true);
  expect(data?.stockProfiles[code]).toEqual({code,publicOperationAdvice:'正式'});
  expect(data?.stockProfiles[other]?.publicOperationAdvice).toBe('独有');expect(fetch).not.toHaveBeenCalled();
});
it('checks without writing, repairs locally edited official files even at the same revision, and keeps private estimates',async()=>{
  const src=join(root,'release'),dst=join(root,'featured-data'),privateFile=join(root,'user-data/user/portfolio/ai-estimates.json');
  publication(src,{[code]:{strategy:'正式'}});publication(dst,{[other]:{strategy:'撤回'}});
  save(privateFile,'private');const release=remote(src);
  expect((await featureUpdate(root,release)).state).toBe('available');expect(existsSync(join(dst,file))).toBe(false);
  expect((await featureUpdate(root,release,true)).count).toBeGreaterThan(0);
  save(join(dst,file),'人工修改');expect((await featureUpdate(root,release,true)).count).toBeGreaterThan(0);
  expect(readFileSync(join(dst,file))).toEqual(readFileSync(join(src,file)));
  expect((await featureUpdate(root,release)).state).toBe('current');
  expect(existsSync(join(dst,'stocks/'+other+'.json'))).toBe(false);expect(readFileSync(privateFile,'utf8')).toBe('private');
});
it('keeps the previous release on a bad download, forbidden stock payload, or invalid manifest',async()=>{
  const dir=join(root,'release'),dst=join(root,'featured-data');publication(dst,{[code]:{strategy:'旧'}});const old=readFileSync(join(dst,file));
  publication(dir,{[code]:{strategy:'新'},[other]:{strategy:'新'}});
  save(join(dir,'stocks/'+other+'.json'),'corrupt');
  await expect(featureUpdate(root,remote(dir),true)).rejects.toThrow('校验');
  publication(dir,{[code]:{valuation:{low:1,high:20}}});
  await expect(featureUpdate(root,remote(dir),true)).rejects.toThrow('公共档案');
  save(join(dir,'catalog.json'),JSON.stringify({schema:2,publishedAt:'now',files:[{path:'../user-data/ai-estimates.json',sha256:'a'.repeat(64)}]}));
  await expect(featureUpdate(root,remote(dir),true)).rejects.toThrow('清单');
  expect(readFileSync(join(dst,file))).toEqual(old);
});
it('pins archive downloads to one GitHub commit; absent releases keep the installed data',async()=>{
  const sha='b'.repeat(40),calls:string[]=[];
  vi.stubGlobal('fetch',async(url:string)=>{calls.push(url);return url.includes('api.github')?Response.json({sha}):new Response(null,{status:404});});
  const release=await archiveSource();expect((await featureUpdate(root,release,true)).state).toBe('unpublished');
  expect(calls).toEqual(['https://api.github.com/repos/xionglaoshi/chives/commits/main','https://raw.githubusercontent.com/xionglaoshi/chives/'+sha+'/featured-data/catalog.json']);
});

it('does not promote a conflicting local strategy after a corrupt cold start',async()=>{
  const bundled=join(root,'featured-data'),local=join(root,'public-data/featured-local');
  publication(bundled,{[code]:{strategy:'已发布'}});publication(local,{[code]:{strategy:'本地'}});
  const warm=featureDataService({bundled,local});await warm.read();
  save(join(bundled,file),'损坏');expect((await warm.read(true))?.stockProfiles[code]?.publicOperationAdvice).toBe('已发布');
  expect(await featureDataService({bundled,local}).read()).toBeNull();
});
