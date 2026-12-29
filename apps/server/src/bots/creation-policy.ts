import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DEFAULT_REPO_ROOT} from '../config.js';

const files=['基金型Bot创建规范.md','策略开发规范.md','基金型Bot验收规范.md'];
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');

// Read the authoritative sources at the boundary. Only the marked instructions
// go to design turns. Historical trading decisions never receive research text.
export function creationPolicy(root=DEFAULT_REPO_ROOT){
  const instructions:string[]=[];
  const sources=files.map(name=>{
    const text=readFileSync(join(root,'docs',name),'utf8');
    const parts=text.split('<!-- creation-policy:start -->');
    const end=parts[1]?.split('<!-- creation-policy:end -->');
    const brief=end?.[0]?.trim();
    if(parts.length!==2||end?.length!==2||!brief||brief.length>1500||text.split('<!-- creation-policy:end -->').length!==2)
      throw Error(name+' 缺少唯一有效的创建执行摘要，请恢复规范。');
    instructions.push(name+'\n'+brief);
    return {name,sha256:hash(text)};
  });
  const digest=hash(JSON.stringify(sources));
  return {digest,sources,instructions:instructions.join('\n')};
}
