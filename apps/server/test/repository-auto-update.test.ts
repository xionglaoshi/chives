import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {repoRoot} from './support.js';

it('uses the local ZIP updater, protects private data and recovers interrupted upgrades',()=>{
  const python=process.env.CALENDAR_PYTHON||(process.platform==='win32'?'python':'python3');
  expect(existsSync(join(repoRoot,'scripts','repository_update.py'))).toBe(false);
  const output=execFileSync(python,['-B',join(repoRoot,'tests','update_state.py')],
    {cwd:repoRoot,encoding:'utf8',timeout:45000,windowsHide:true});
  expect(output.match(/hard interruption, edit protection and recovery passed/g)).toHaveLength(2);
  expect(output).toContain('rollback preserved all five private files');
  expect(output).toContain('upgrade preserved all five private files');
},50000);
