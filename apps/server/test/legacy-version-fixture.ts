// Legacy compatibility tests only. Chives neither pins nor installs a DSH kernel.
import {vi} from 'vitest';

vi.mock('node:fs',async importOriginal=>{
  const fs=await importOriginal<typeof import('node:fs')>();
  const {fileURLToPath}=await import('node:url');
  const file=fileURLToPath(new URL('../../../config/dsh-version',import.meta.url));
  return {...fs,readFileSync:(...args:Parameters<typeof fs.readFileSync>)=>{
    if(args[0]===file&&args[1]==='utf8')return '0.2.2-rc.5\n';
    return fs.readFileSync(...args);
  }};
});
