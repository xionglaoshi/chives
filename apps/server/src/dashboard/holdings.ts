import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {AppError} from '../errors.js';

export function holdings(repoRoot:string,dshHome:string,body:Record<string,unknown>){
 const cwd=join(repoRoot,'packages','portfolio-mcp');
 return new Promise<unknown>((resolve,reject)=>{
  const python=process.env.CALENDAR_PYTHON ?? (process.platform==='win32'?'python':'python3');
  const child=execFile(python,['-m','portfolio_mcp.workbench'],{
   cwd,env:{PYTHONPATH:process.env.PYTHONPATH,DSH_HOME:dshHome,DSH_FINANCE_PROFILE_DIR:process.env.DSH_FINANCE_PROFILE_DIR,
    HOME:process.env.HOME,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,PYTHONUTF8:"1"},timeout:15000
  },(error,output)=>{
   if(error)return reject(new AppError(500,'ledger','读取或保存持仓失败，请重试。'));
   try{
    const value=JSON.parse(output);
    if(!value.ok)throw new AppError(400,'position',value.error?.message??'请核对持仓字段。');
    if(value.warnings.includes('portfolio_corrupt'))throw new AppError(409,'ledger','持仓文件异常，请先恢复备份。');
    resolve(value.data);
   }catch(e){reject(e);}
  });
  child.stdin?.on('error',reject);
  child.stdin?.end(JSON.stringify(body));
 });
}
