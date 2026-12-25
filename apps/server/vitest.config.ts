import {execFileSync} from 'node:child_process';
import {existsSync,readdirSync} from 'node:fs';
import {delimiter,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';

const root=join(dirname(fileURLToPath(import.meta.url)),'..','..');
const windows=process.platform==='win32';

/** The server spawns Python helpers. They need the workspace packages importable and an
 *  interpreter new enough for `Z` timestamps, otherwise a healthy run reports a misleading
 *  500 or archive-write error. Only fill in what the caller left unset, so the isolated
 *  release runner and start.py keep authority over both values. */
function pythonEnvironment(){
  const env:Record<string,string>={};
  if(!process.env.PYTHONPATH){
    const packages=join(root,'packages');
    const paths=existsSync(packages)
      ? readdirSync(packages).map(name=>join(packages,name,'src')).filter(path=>existsSync(path))
      : [];
    if(paths.length)env.PYTHONPATH=paths.join(delimiter);
  }
  if(!process.env.CALENDAR_PYTHON){
    const supported=(command:string)=>{
      try{
        execFileSync(command,['-c','import sys;sys.exit(sys.version_info<(3,11))'],{stdio:'ignore',timeout:10000});
        return command;
      }catch{return undefined;}
    };
    const candidates=windows?['python','python3']:['python3','python3.13','python3.12','python3.11'];
    for(const command of candidates){
      const found=supported(command);
      if(found){env.CALENDAR_PYTHON=found;break;}
    }
  }
  return env;
}

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    env: pythonEnvironment()
  }
});
