import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {fundCreationLimits} from '../api/protocol.js';

const limit=fundCreationLimits.introVideoBytes;
const signatures={mp4:Buffer.from('ftyp'),webm:Buffer.from([0x1a,0x45,0xdf,0xa3])};
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

export const fundIntroVideo=z.strictObject({
  type:z.enum(['video/mp4','video/webm']),
  data:z.string().min(16).max(Math.ceil(limit/3)*4),
}).superRefine(({type,data},ctx)=>{
  const bytes=Buffer.from(data,'base64');
  const header=type==='video/mp4'?bytes.subarray(4,8).equals(signatures.mp4):bytes.subarray(0,4).equals(signatures.webm);
  if(bytes.length<12||bytes.length>limit||bytes.toString('base64')!==data||!header)
    ctx.addIssue({code:'custom',path:['data'],message:'简介视频必须为有效的 MP4 或 WebM，每个视频最多 8 MB。'});
});
export type FundIntroVideo=z.infer<typeof fundIntroVideo>;

function location(root:string,video:FundIntroVideo){
  const directory=join(root,'assets');
  return {directory,file:join(directory,video.type==='video/mp4'?'introduction.mp4':'introduction.webm')};
}

export function prepareFundIntroVideo(root:string,video:FundIntroVideo){
  const {directory,file}=location(root,video);
  mkdirSync(directory,{recursive:true,mode:0o700});
  if(!lstatSync(directory).isDirectory())throw Error('基金 Bot 视频目录必须为实体目录');
  if(lstatSync(file,{throwIfNoEntry:false})){
    readFundIntroVideo(root,video);
    return;
  }
  writeFileSync(file,Buffer.from(video.data,'base64'),{flag:'wx',mode:0o600,flush:true});
}

export function readFundIntroVideo(root:string,video:FundIntroVideo){
  const {directory,file}=location(root,video);
  const dir=lstatSync(directory,{throwIfNoEntry:false});
  if(!dir)return;
  if(!dir.isDirectory())throw Error('基金 Bot 视频目录必须为实体目录');
  const entry=lstatSync(file,{throwIfNoEntry:false});
  if(!entry)return;
  if(!entry.isFile()||entry.size>limit)throw Error('基金 Bot 视频文件无效');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  let bytes:Buffer;
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>limit)throw Error('基金 Bot 视频文件无效');
    bytes=readFileSync(fd);
  }finally{closeSync(fd);}
  if(digest(bytes)!==digest(Buffer.from(video.data,'base64')))throw Error('基金 Bot 视频与创建包摘要不一致');
  return bytes;
}

export function fundVideoBounds(range:string|undefined,length:number){
  if(!range)return {start:0,end:length-1};
  const match=/^bytes=(\d{0,15})-(\d{0,15})$/.exec(range);
  if(!match||(!match[1]&&!match[2]))return;
  const start=match[1]?Number(match[1]):Math.max(0,length-Number(match[2]));
  const end=match[1]&&match[2]?Math.min(length-1,Number(match[2])):length-1;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=length)return;
  return {start,end};
}
