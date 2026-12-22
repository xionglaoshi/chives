import {afterEach,expect,it,vi} from 'vitest';
import {realpathSync,mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {findBinary,hostInvocation} from '../src/harness/host-binary.js';

const homes:string[]=[];
function temp(){
  const root=mkdtempSync(join(tmpdir(),'中文 & %TEMP% ! '));
  homes.push(root);
  return root;
}
function write(path:string,content=''){
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,content,{mode:0o755});
}
afterEach(()=>{for(const root of homes.splice(0))rmSync(root,{recursive:true,force:true});});

for(const [id,pkg,entry] of [
  ['codex','@openai/codex','bin/codex.js'],
  ['claude','@anthropic-ai/claude-code','new/cli.mjs'],
  ['dsh','@deepseek-ai/dsh','lib/bin.cjs'],
  ['opencode','opencode-ai','bin/opencode'],
] as const){
  for(const local of [false,true])it(id+' resolves '+(local?'project':'global')+' npm entry and passes literal arguments',()=>{
    const home=temp(),modules=join(home,'node_modules'),bin=local?join(modules,'.bin'):home;
    const root=join(modules,pkg),file=join(root,entry);
    write(join(bin,id+(local?'.ps1':'.cmd')),'exit 99');
    write(join(root,'package.json'),JSON.stringify({name:pkg,bin:local?entry:{[id]:entry}}));
    write(file,'console.log(JSON.stringify(process.argv.slice(2)))');
    const found=findBinary(id,true,'relative;"'+bin+'"');
    expect(found).toBe(realpathSync(file));
    const args=['--config',home,'a & b | %PATH% ! 你好 "文本"','换\n行'];
    const command=hostInvocation(found!,args,true);
    expect(JSON.parse(execFileSync(command.command,command.args,{encoding:'utf8',shell:false}))).toEqual(args);
    const native=join(bin,id+'.exe');
    write(native);
    expect(findBinary(id,true,bin)).toBe(native);
    expect(hostInvocation(native,args,true)).toEqual({command:native,args});
  });
}

it('skips invalid package paths, mismatched names, shell files and directories',()=>{
  const bin=temp(),root=join(bin,'node_modules/@openai/codex'),next=temp();
  write(join(bin,'codex.cmd'));
  mkdirSync(join(bin,'codex.exe'));
  write(join(next,'codex.com'));
  for(const [name,entry] of [['bad','cli.js'],['@openai/codex','../outside.js'],['@openai/codex','host.cmd']] as const){
    write(join(root,'package.json'),JSON.stringify({name,bin:entry}));
    write(join(root,entry));
    expect(findBinary('codex',true,bin+';'+next)).toBe(join(next,'codex.com'));
  }
  expect(findBinary('mcp',true,next)).toBeUndefined();
});

it('recognizes a Python console launcher and ignores bare Windows batch wrappers',()=>{
  const dir=temp();
  write(join(dir,'hermes.cmd'));
  expect(findBinary('hermes',true,dir)).toBeUndefined();
  write(join(dir,'hermes.exe'));
  expect(findBinary('hermes',true,dir)).toBe(join(dir,'hermes.exe'));
});

it.skipIf(process.platform==='win32')('preserves POSIX executables and rejects a package entry symlink outside the package',()=>{
  const dir=temp(),pkg=join(dir,'node_modules/@openai/codex');
  write(join(dir,'codex'));
  expect(findBinary('codex',false,dir)).toBe(join(dir,'codex'));
  write(join(dir,'codex.cmd'));
  write(join(pkg,'package.json'),JSON.stringify({name:'@openai/codex',bin:'cli.js'}));
  symlinkSync(join(dir,'codex'),join(pkg,'cli.js'));
  expect(findBinary('codex',true,dir)).toBeUndefined();
});

it('finds a single local host under a short desktop PATH without changing PATH',()=>{
  const home=temp(),bin=temp();
  vi.stubEnv('HOME',home);
  vi.stubEnv('USERPROFILE',home);
  vi.stubEnv('APPDATA',join(home,'Roaming'));
  vi.stubEnv('PATH',bin);
  try{
    const local=join(home,'.local/bin/hermes.exe');
    const code=join(home,'.opencode/bin/opencode');
    const npm=join(home,'Roaming/npm');
    write(local);write(code);
    write(join(home,'.opencode/bin/codex'));
    write(join(npm,'codex.cmd'));
    write(join(npm,'node_modules/@openai/codex/package.json'),JSON.stringify({name:'@openai/codex',bin:'cli.js'}));
    const entry=join(npm,'node_modules/@openai/codex/cli.js');
    write(entry);
    expect(findBinary('hermes',true)).toBe(local);
    expect(findBinary('codex',true)).toBe(realpathSync(entry));
    expect(findBinary('hermes',true,bin)).toBeUndefined();
    if(process.platform!=='win32'){
      expect(findBinary('opencode',false)).toBe(code);
      expect(findBinary('codex',false)).toBeUndefined();
      write(join(bin,'opencode'));
      expect(findBinary('opencode',false)).toBe(join(bin,'opencode'));
    }
    expect(process.env.PATH).toBe(bin);
  }finally{vi.unstubAllEnvs();}
});

it('uses absolute pnpm and Volta locations only after inherited host commands',()=>{
  const home=temp(),bin=temp(),local=join(home,'Local');
  vi.stubEnv('HOME',home);
  vi.stubEnv('USERPROFILE',home);
  vi.stubEnv('LOCALAPPDATA',local);
  vi.stubEnv('PATH',bin);
  vi.stubEnv('PNPM_HOME',join(home,'pnpm'));
  vi.stubEnv('VOLTA_HOME',join(home,'volta'));
  try{
    for(const [name,dir] of [['codex','pnpm'],['claude','volta/bin'],['dsh','Local/Volta/bin'],['opencode','Local/pnpm']] as const){
      const file=join(home,dir,name+'.exe');
      write(file);
      expect(findBinary(name,true)).toBe(file);
      expect(findBinary(name,true,bin)).toBeUndefined();
      write(join(bin,name+'.exe'));
      expect(findBinary(name,true)).toBe(join(bin,name+'.exe'));
    }
    if(process.platform!=='win32'){
      for(const dir of ['pnpm','volta/bin','.volta/bin','.local/share/pnpm']){
        const file=join(home,dir,'codex');
        write(file);
        expect(findBinary('codex',false)).toBe(file);
        rmSync(file);
      }
    }
    expect(process.env.PATH).toBe(bin);
  }finally{vi.unstubAllEnvs();}
});

it('locates pnpm 11 and older global entries without running a shell wrapper',()=>{
  const home=temp(),bin=join(home,'bin');
  vi.stubEnv('PATH',temp());
  vi.stubEnv('PNPM_HOME',home);
  vi.stubEnv('USERPROFILE',temp());
  vi.stubEnv('HOME',temp());
  try{
    for(const [dir,layout] of [[bin,'v11/c23e-1a29697f3db-76523cfc442e1826'],[home,'5']] as const){
      const root=join(home,'global',layout,'node_modules/@openai/codex');
      const shim=join(dir,'codex.cmd');
      write(join(root,'package.json'),JSON.stringify({name:'@openai/codex',bin:{codex:'bin/main.js'}}));
      const file=join(root,'bin/main.js');
      write(file);
      write(shim,'exit 9');
      expect(findBinary('codex',true,dir)).toBeUndefined();
      write(shim,'"%~dp0\\'+(dir===bin?'..\\':'')+'global\\'+layout.replaceAll('/','\\')+'\\node_modules\\@openai\\codex\\bin\\main.js" %*');
      expect(findBinary('codex',true)).toBe(realpathSync(file));
      expect(findBinary('codex',true,dir)).toBe(realpathSync(file));
      rmSync(shim);
    }
    if(process.platform!=='win32'){
      write(join(bin,'codex'));
      expect(findBinary('codex',false)).toBe(join(bin,'codex'));
    }
  }finally{vi.unstubAllEnvs();}
});
