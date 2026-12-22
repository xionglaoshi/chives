import {lstat,mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {digest,parseCatalog,parseObject,type Catalog} from '../dashboard/feature-data.js';

export type FeatureSource={revision:string;file:(path:string)=>Promise<Buffer|null>};
const repo='xionglaoshi/chives';
async function githubFile(url:string,missing=false){
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
  if(response.status===404&&missing)return null;
  if(!response.ok||!response.body)throw Error('GitHub 暂不可用 ('+response.status+')');
  const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)return Buffer.concat(parts,size);
    size+=value.length;if(size>32*1024*1024)throw Error('特色数据文件过大');parts.push(value);}}
  finally{await reader.cancel();}
}
// Source archives have no .git. Resolve main once so every object comes from one commit.
export async function archiveSource():Promise<FeatureSource>{
  const response=await githubFile('https://api.github.com/repos/'+repo+'/commits/main');
  const revision=JSON.parse(response!.toString()).sha;
  if(typeof revision!=='string'||!/^([a-f0-9]{40})$/.test(revision))throw Error('GitHub 版本无效');
  return {revision,file:path=>githubFile('https://raw.githubusercontent.com/'+repo+'/'+revision+'/featured-data/'+path,true)};
}
const absent=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
async function localFile(path:string){return readFile(path).catch(e=>{if(absent(e))return null;throw e;});}
async function regular(path:string,dir=false){
  const s=await lstat(path).catch(e=>{if(absent(e))return null;throw e;});
  if(s&&(dir?!s.isDirectory():!s.isFile()))throw Error('更新路径必须为本机的普通目录或文件');
}
export async function featureUpdate(root:string,source:FeatureSource,install=false){
  const dir=join(root,'featured-data'),bytes=await source.file('catalog.json');
  const item=(state:string,count=0)=>({id:'featured',state,count});
  if(!bytes)return item('unpublished');
  const c=parseCatalog(bytes);
  if(c.files.some(f=>f.path.startsWith('rankings/')))throw Error('机会榜单条目仅由本机采集');
  await regular(dir,true);await regular(join(dir,'catalog.json'));
  const previous=await localFile(join(dir,'catalog.json'));
  let old:Catalog|undefined;try{if(previous)old=parseCatalog(previous);}catch{/* Repair corrupt manifests from the official release. */}
  const paths=new Set(c.files.map(e=>e.path)),deleted=(old?.files??[]).map(f=>f.path).filter(p=>!paths.has(p));
  const dirty:typeof c.files=[];
  for(const f of c.files){
    const path=join(dir,f.path);await regular(dirname(path),true);await regular(path);
    const b=await localFile(path);if(!b||digest(b)!==f.sha256)dirty.push(f);
    else if(install)parseObject(f,b);
  }
  const count=dirty.length+deleted.length+(previous?.equals(bytes)?0:1);
  if(!count||!install)return item(count?'available':'current',count);
  const stage=await mkdtemp(join(root,'.featured-update-')),done:{path:string;old:boolean;installed:boolean}[]=[];
  let keep=false;
  try{
    for(let i=0;i<dirty.length;i+=8){
      const results=await Promise.allSettled(dirty.slice(i,i+8).map(async f=>{
        const b=await source.file(f.path);if(!b)throw Error('GitHub 发布缺少 '+f.path);parseObject(f,b);
        const p=join(stage,'next',f.path);await mkdir(dirname(p),{recursive:true});await writeFile(p,b);
      }));
      for(const r of results)if(r.status==='rejected')throw r.reason;
    }
    await mkdir(join(stage,'next'),{recursive:true});await writeFile(join(stage,'next','catalog.json'),bytes);
    for(const path of [...dirty.map(f=>f.path),...deleted,'catalog.json']){
      const target=join(dir,path),backup=join(stage,'old',path);
      await regular(dirname(target),true);await regular(target);await mkdir(dirname(target),{recursive:true});
      await mkdir(dirname(backup),{recursive:true});
      const moved=await rename(target,backup).then(()=>true,e=>{if(absent(e))return false;throw e;});
      const entry={path,old:moved,installed:false};done.push(entry);
      if(path==='catalog.json'||paths.has(path)){await rename(join(stage,'next',path),target);entry.installed=true;}
    }
  }catch(error){
    for(const e of done.reverse())try{
      if(e.installed)await rm(join(dir,e.path),{force:true});
      if(e.old)await rename(join(stage,'old',e.path),join(dir,e.path));
    }catch{keep=true;}
    throw error;
  }finally{if(!keep)await rm(stage,{recursive:true,force:true});}
  return item('current',count);
}
