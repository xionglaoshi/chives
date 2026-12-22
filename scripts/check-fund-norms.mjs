import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo=fileURLToPath(new URL('../',import.meta.url));
export const fundNorms=[
  ['基金型Bot创建规范.md','Chives基金型Bot创建规范.md'],
  ['基金型Bot验收规范.md','Chives基金型Bot验收规范.md'],
  ['策略开发规范.md','Chives策略开发规范.md'],
];

export function readFundNorm(source){
  const file=join(repo,'docs',source);
  const raw=readFileSync(file,'utf8');
  const digest=createHash('sha256').update(raw).digest('hex');
  const wikiNames=new Map(fundNorms);
  const body=raw.replace(/\]\(([^)\n]+)\)/g,(link,target)=>{
    if(/^(?:[a-z]+:|#|\/)/i.test(target))return link;
    const [path,anchor]=target.split('#');
    const wiki=wikiNames.get(path);
    if(wiki)return ']('+wiki+(anchor?'#'+anchor:'')+')';
    return '](<'+resolve(dirname(file),path)+(anchor?'#'+anchor:'')+'>)';
  });
  return {file,digest,body};
}

export function checkFundNorms(wikiDir){
  for(const [source,mirror] of fundNorms){
    const {digest,body}=readFundNorm(source);
    const saved=readFileSync(join(wikiDir,mirror),'utf8');
    const boundary=saved.indexOf('\n---\n',4);
    if(!saved.startsWith('---\n')||boundary<0)throw Error(mirror+' 缺少 WIKI 元数据');
    const markdown=saved.slice(boundary+5).trimStart();
    const header='来源摘要为 `'+digest+'`。';
    if(!markdown.startsWith(header)||markdown.slice(markdown.indexOf('\n')+1).trimStart()!==body)
      throw Error(mirror+' 与源码规范或摘要不一致');
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==3)throw Error('用法：node scripts/check-fund-norms.mjs <WIKI 研究与设计目录>');
  checkFundNorms(process.argv[2]);
  console.log('3 份基金型 Bot 规范及 SHA-256 摘要一致');
}
