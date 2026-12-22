import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { installedFundIds } from '../bots/fund-install.js';
import { DATABASE_FILE } from '../store/index.js';

/** Move prior-user local work to recovery before opening a new user database. */
export function resetWorkspaceIfUserDataIsMissing(dataDir: string, workspaceDir: string | undefined): void {
  const root = dirname(dataDir);
  const workspace = join(root, 'workspace');
  if (dataDir !== join(root, 'user-data') || !workspaceDir || resolve(workspaceDir) !== workspace ||
      existsSync(join(dataDir, DATABASE_FILE))) return;
  const funds=installedFundIds(root);
  const hasWorkspace=existsSync(workspace);
  if(!hasWorkspace&&!funds.length)return;
  const runtime = join(root, 'runtime');
  mkdirSync(runtime, { recursive: true });
  const recovery = mkdtempSync(join(runtime, 'user-reset-'));
  const pending:{from:string;to:string}[]=[];
  if(hasWorkspace)pending.push({from:workspace,to:join(recovery,'workspace')});
  if(funds.length){
    mkdirSync(join(recovery,'bots'),{mode:0o700});
    for(const fund of funds)pending.push({from:join(root,'bots',fund),to:join(recovery,'bots',fund)});
  }
  const completed:typeof pending=[];
  try {
    for(const entry of pending){
      renameSync(entry.from,entry.to);
      completed.push(entry);
    }
  } catch (error) {
    for(const entry of completed.reverse())renameSync(entry.to,entry.from);
    rmSync(recovery,{recursive:true,force:true});
    throw error;
  }
}
