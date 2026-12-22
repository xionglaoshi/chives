import {accessSync, constants, readFileSync, realpathSync, statSync} from 'node:fs';
import {basename, dirname, extname, isAbsolute, join, relative, resolve, sep} from 'node:path';

export const cli=['codex','claude','opencode','hermes','dsh','codebuddy'];
const packages:Record<string,string>={
  codebuddy:'@tencent-ai/codebuddy-code',codex:'@openai/codex',claude:'@anthropic-ai/claude-code',
  opencode:'opencode-ai',dsh:'@deepseek-ai/dsh',
};

function executable(path:string){
  try{
    accessSync(path,constants.X_OK);
    return statSync(path).isFile();
  }catch{return false;}
}

function inside(root:string,entry:string){
  const part=relative(root,entry);
  return part!==''&&part!=='..'&&!part.startsWith('..'+sep)&&!isAbsolute(part);
}

// npm's global directory and a project's node_modules/.bin use different layouts.
// Never pass the prompt or user paths to a command interpreter.
function packageBinary(dir:string,name:string){
  const pkg=packages[name];
  if(!pkg)return;
  const base=basename(dir).toLowerCase()==='.bin'?dirname(dir):join(dir,'node_modules');
  try{
    const root=realpathSync(join(base,pkg));
    const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
    if(manifest.name!==pkg)return;
    const entry=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.[name];
    if(typeof entry!=='string'||!entry||isAbsolute(entry)||/[:\0]/.test(entry))return;
    const file=resolve(root,entry);
    if(!inside(root,file)||!inside(root,realpathSync(file))||!statSync(file).isFile())return;
    if(!['','.js','.mjs','.cjs','.exe','.com'].includes(extname(file).toLowerCase()))return;
    return file;
  }catch{return;}
}

// Resolve only the named package explicitly referenced by a pnpm wrapper.
// Different releases place globals in numbered or per-install directories.
function pnpmBinary(dir:string,name:string,shim:string){
  const pkg=packages[name];
  if(!pkg)return;
  try{
    if(statSync(shim).size>65536)return;
    const body=readFileSync(shim,'utf8').replaceAll('\\','/');
    const nested=basename(dir).toLowerCase()==='bin';
    const home=nested?dirname(dir):dir;
    const entries=new Set<string>();
    const refs=/(?:%~dp0|%dp0%|\$basedir)\/?(\.\.\/)?global\/(\d+|v\d+\/[a-zA-Z0-9_-]+)\/node_modules\//gi;
    for(const match of body.matchAll(refs)){
      if(Boolean(match[1])!==nested)continue;
      const suffix=body.slice(match.index!+match[0].length);
      if(!suffix.startsWith(pkg+'/'))continue;
      const file=packageBinary(join(home,'global',match[2]!),name);
      if(file)entries.add(file);
    }
    if(entries.size===1)return [...entries][0];
  }catch{return;}
}

export function findBinary(name:string,windows=process.platform==='win32',path?:string){
  if(!cli.includes(name))return;
  const dirs=(path??process.env.PATH??'').split(windows?';':':');
  // A GUI or login service may not have read the user's shell profile.
  // Explicit search paths stay isolated, and normal PATH entries always win.
  if(path===undefined){
    const home=windows?process.env.USERPROFILE:process.env.HOME;
    if(home&&isAbsolute(home)){
      dirs.push(join(home,'.local','bin'));
      if(name==='opencode')dirs.push(join(home,'.opencode','bin'));
      if(!windows)dirs.push(join(home,'.npm-global','bin'));
    }
    const pnpm=process.env.PNPM_HOME,volta=process.env.VOLTA_HOME;
    if(pnpm&&isAbsolute(pnpm))dirs.push(pnpm,join(pnpm,'bin'));
    if(volta&&isAbsolute(volta))dirs.push(join(volta,'bin'));
    if(!windows&&home&&isAbsolute(home)){
      dirs.push(join(home,'.volta','bin'),join(home,'.local','share','pnpm'),join(home,'.local','share','pnpm','bin'));
      if(process.platform==='darwin')dirs.push(join(home,'Library','pnpm'),join(home,'Library','pnpm','bin'));
    }
    const local=process.env.LOCALAPPDATA;
    if(windows&&local&&isAbsolute(local))dirs.push(join(local,'Volta','bin'),join(local,'pnpm'),join(local,'pnpm','bin'));
    const roaming=process.env.APPDATA;
    if(windows&&roaming&&isAbsolute(roaming))dirs.push(join(roaming,'npm'));
  }
  for(const value of dirs){
    const dir=windows?value.trim().replace(/^"(.*)"$/,'$1'):value;
    if(!dir||!isAbsolute(dir))continue;
    if(!windows){
      const binary=join(dir,name);
      if(executable(binary))return binary;
      continue;
    }
    for(const ext of ['.exe','.com']){
      const binary=join(dir,name+ext);
      if(executable(binary))return binary;
    }
    for(const ext of ['.cmd','.ps1']){
      const shim=join(dir,name+ext);
      if(!executable(shim))continue;
      const file=packageBinary(dir,name)??pnpmBinary(dir,name,shim);
      if(file)return file;
    }
  }
}

export function hostInvocation(binary:string,args:string[],windows=process.platform==='win32'){
  return windows&&!/\.(exe|com)$/i.test(binary)
    ?{command:process.execPath,args:[binary,...args]}:{command:binary,args};
}
