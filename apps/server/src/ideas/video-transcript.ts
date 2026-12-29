import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AppError} from '../errors.js';
import {type Audio,transcript,unavailable} from './video-source.js';
import type {Material} from './article.js';

const run=promisify(execFile);
export async function recognize(a:Audio,root:string):Promise<Material>{
 if(process.platform!=='darwin'||!(a.seconds>0&&a.seconds<=3600))
   throw new AppError(422,'video_system','无公开字幕。独立音轨需 macOS 26 及以上、已安装的简体中文语音资源，限一小时。');
 const dir=await mkdtemp(join(tmpdir(),'chives-speech-'));
 const input=join(dir,'speech.m4a'),bin=join(dir,'speech');
 try{
   const r=await fetch(a.audio,{signal:AbortSignal.timeout(45000),credentials:'omit',redirect:'error',
     headers:{Referer:a.url,'User-Agent':'Mozilla/5.0'}});
   if(!r.ok||!r.body||Number(r.headers.get('content-length'))>45000000){await r.body?.cancel();throw unavailable();}
   let size=0;
   const parts:Buffer[]=[];
   for await(const chunk of r.body){
     if((size+=chunk.length)>45000000)throw unavailable();
     parts.push(Buffer.from(chunk));
   }
   const data=Buffer.concat(parts);
   if(!data.includes('soun')||data.includes('vide'))throw unavailable();
   await writeFile(input,data,{mode:0o600});
   await run('/usr/bin/swiftc',['-parse-as-library',join(root,'scripts/video-speech.swift'),'-o',bin],{timeout:60000});
   const {stdout}=await run(bin,[input],{timeout:240000,maxBuffer:2000000});
   return {platform:a.platform,url:a.url,kind:'系统口播转写',text:transcript(JSON.parse(stdout),a.seconds)};
 }catch(e){
   if(e instanceof AppError)throw e;
   throw new AppError(422,'video_speech','独立音轨读取或系统转写失败。请检查 macOS 26、开发者命令行工具和简体中文语音资源，或粘贴口播稿。');
 }finally{await rm(dir,{recursive:true,force:true});}
}
