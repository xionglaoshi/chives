import {priority} from './priority.js';
import type {IncomingMessage} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {AppError} from '../errors.js';

const max=64*1024*1024;
let running=false;
function format(b:Buffer){
  const tag=b.toString('ascii',0,4);
  if(b.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'png';
  if(b.subarray(0,3).toString('hex')==='ffd8ff')return 'jpg';
  if(tag==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp';
  if(tag==='RIFF'&&b.toString('ascii',8,12)==='WAVE')return 'wav';
  if(tag==='FORM'&&['AIFF','AIFC'].includes(b.toString('ascii',8,12)))return 'aiff';
  if(b.toString('ascii',4,8)==='ftyp')return 'mp4';
  if(tag.startsWith('ID3')||(b[0]===255&&((b[1]??0)&224)===224))return 'mp3';
  throw new AppError(415,'idea_media_format','请选择 MP4、MOV、M4A、MP3、WAV、AIFF、JPEG、PNG 或 WebP 文件。');
}

export async function inspectMedia(root:string,request:IncomingMessage,url:URL,signal:AbortSignal){
  if(process.platform!=='darwin')throw new AppError(422,'idea_platform','当前系统请使用字幕或粘贴原文。');
  if(running)throw new AppError(409,'idea_media_running','已有材料正在读取。');
  const start=Number(url.searchParams.get('start')??0);
  const end=Number(url.searchParams.get('end')??start+600);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end-start>600)
    throw new AppError(400,'idea_range','每次可读最多 600 秒，请调整起止时间。');
  if(Number(request.headers['content-length'])>max)throw new AppError(413,'idea_size','请选择不超过 64 MB 的材料。');
  running=true;
  let folder:string|undefined;
  try{
    const pieces:Buffer[]=[];
    let size=0;
    for await(const chunk of request){
      size+=chunk.length;
      if(size>max)throw new AppError(413,'idea_size','材料过大。');
      pieces.push(chunk);
    }
    const bytes=Buffer.concat(pieces);
    const ext=format(bytes);
    folder=await mkdtemp(join(tmpdir(),'chives-media-'));
    const file=join(folder,'input.'+ext);
    await writeFile(file,bytes,{mode:0o600});
    const kind=['jpg','png','webp'].includes(ext)?'image':'media';
    const output=await priority.run(signal,()=>new Promise<string>((resolve,reject)=>{
      const child=execFile('/usr/bin/swift',[join(root,'scripts','idea_media.swift'),file,kind,String(start),String(end)],
        {maxBuffer:1024*1024,encoding:'utf8'},(err,text)=>err?reject(err):resolve(text));
      priority.supervise(child,signal,240000);
    }));
    return JSON.parse(output);
  }catch(e){
    if(e instanceof AppError)throw e;
    throw new AppError(422,'idea_media_error','本机未能解析。请检查 Swift、中文语音模型和媒体格式，或上传字幕。');
  }finally{
    running=false;
    if(folder)await rm(folder,{recursive:true,force:true});
  }
}
