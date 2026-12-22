// Vite parses # and ? in absolute asset paths as URL delimiters. Build
// from a short-lived source view, reusing the installed dependency tree.
import {cpSync,existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

const web=dirname(fileURLToPath(import.meta.url));
const root=resolve(web,'../..');
const unsafe=/[?#]|%[a-f0-9]{2}/i;
if(!unsafe.test(web)&&!process.argv.includes('--staged')){
  await build({root:web});
}else{
  const parents=[tmpdir(),process.platform==='win32'?process.env.PUBLIC:'/tmp'];
  let stage;
  for(const parent of parents){
    if(!parent)continue;
    try{
      const path=realpathSync(parent);
      if(!unsafe.test(path)){stage=mkdtempSync(join(path,'chives-web-'));break;}
    }catch{/* try another system temporary directory */}
  }
  if(!stage)throw Error('请将 TMPDIR 或 TEMP 指向可写且不含 #、?、百分号编码的临时目录。');
  try{
    for(const name of [
      'apps/web/src','apps/web/public','apps/web/vite.config.ts','apps/web/package.json',
      'apps/web/index.html','apps/web/tsconfig.json','apps/server/src/bots/pixel-icons.ts',
      'tsconfig.base.json','package.json','INSTALL.md','docs/strategy/guides',
      'docs/设置中心.md','docs/Agent接入.md','docs/投研工具.md',
      'config/ask-ai-prompts.json','config/market-public.json',
      'config/fund-native-parameters.json','config/fund-strategies.json',
      'packages/chives-terminal/chives_terminal/command-reference.json',
      'packages/chives-terminal/chives_terminal/workbench-content.json',
    ]){
      const dest=join(stage,name);
      mkdirSync(dirname(dest),{recursive:true});
      cpSync(join(root,name),dest,{recursive:true});
    }
    const view=join(stage,'apps/web');
    symlinkSync(join(web,'node_modules'),join(view,'node_modules'),process.platform==='win32'?'junction':'dir');
    await build({root:view});
    if(!existsSync(join(view,'dist/index.html')))throw Error('未生成工作台页面');
    cpSync(join(view,'dist'),join(web,'dist'),{recursive:true});
  }finally{
    rmSync(stage,{recursive:true,force:true});
  }
}
