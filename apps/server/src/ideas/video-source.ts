import {existsSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {AppError} from '../errors.js';
import type {Material} from './article.js';

export type Audio={url:string;platform:string;audio:string;seconds:number};
export type Source=Material|Audio;
export const unavailable=()=>new AppError(422,'video_missing','没有可核对的公开字幕或独立音轨。请提供完整口播稿，简介和摘要不能用于复现策略。');
export function secureMedia(value:string,domains:string[]){
 const url=new URL(value);
 if(url.protocol!=='https:'||url.username||url.password||(url.port&&!(url.port==='8082'&&url.hostname.endsWith('.mcdn.bilivideo.cn')))||
   !domains.some(d=>url.hostname===d||url.hostname.endsWith('.'+d)))throw unavailable();
 return url.href;
}
export function clock(ms:number){
 const s=Math.floor(ms/1000);
 return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
}
export type Cue={start:number;end:number;text:string};
export function transcript(cues:Cue[],seconds:number){
 if(!Number.isFinite(seconds)||seconds<=0||!cues.length)throw unavailable();
 let last=-1;
 const lines=cues.map(c=>{
   if(!Number.isFinite(c.start)||!Number.isFinite(c.end)||c.start<0||c.start<last||c.end<=c.start||
     c.end>seconds*1000+3000||typeof c.text!=='string'||!c.text.trim())throw unavailable();
   last=c.start;
   return '**'+clock(c.start)+'–'+clock(c.end)+'**　'+c.text.trim();
 });
 const tolerance=Math.min(30,seconds*.15);
 if(cues[0]!.start>tolerance*1000||cues.at(-1)!.end<(seconds-tolerance)*1000)
   throw new AppError(422,'video_partial','文字时间范围未覆盖视频首尾，请核对是否为试听或缺失片段。');
 if(cues.some((c,i)=>i>0&&c.start-cues[i-1]!.end>60000))throw new AppError(422,'video_gap','口播存在超过一分钟的空白，请核对原稿。');
 const text=lines.join('\n\n');
 if(text.length>48000)throw new AppError(422,'video_long','口播稿超过 48000 字，请分集提交。');
 return text;
}
export async function jsonData(url:string,signal:AbortSignal,options:RequestInit={}){
 const response=await fetch(url,{...options,credentials:'omit',redirect:'error',signal});
 if(!response.ok||!response.body||Number(response.headers.get('content-length'))>5000000)throw unavailable();
 const reader=response.body.getReader(),chunks:Buffer[]=[];
 let bytes=0;
 try{
   for(;;){
     const {value,done}=await reader.read();if(done)break;
     if((bytes+=value.length)>5000000)throw unavailable();
     chunks.push(Buffer.from(value));
   }
 }finally{await reader.cancel();}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function bili(bvid:string,part:number,signal:AbortSignal):Promise<Source>{
 const api=async(path:string)=>(await jsonData('https://api.bilibili.com/x/'+path,signal,
   {headers:{Referer:'https://www.bilibili.com/','User-Agent':'Mozilla/5.0'}})).data;
 const info=await api('web-interface/view?bvid='+bvid);
 const page=info?.pages?.[part-1];
 if(!page||!Number.isSafeInteger(page.cid)||!(page.duration>0)||info.bvid!==bvid)throw unavailable();
 const url='https://www.bilibili.com/video/'+bvid+'/'+(part===1?'':'?p='+part);
 const platform='哔哩哔哩',seconds=page.duration;
 const q='bvid='+bvid+'&cid='+page.cid;
 const result=await api('player/v2?'+q).catch(()=>undefined);
 const list=result?.subtitle?.subtitles;
 if(Array.isArray(list)){
   for(const sub of list.filter(s=>/^zh/i.test(s.lan)).slice(0,3)){
     try{
       const src=secureMedia(new URL(sub.subtitle_url,url).href,['hdslb.com','subtitle.bilibili.com']);
       const {body}=await jsonData(src,signal);
       const cues=body.map((x:{from:number;to:number;content:string})=>({start:x.from*1000,end:x.to*1000,text:x.content}));
       return {platform,url,kind:'在线字幕',text:transcript(cues,seconds)};
     }catch{/* incomplete subtitles need a full audio track */}
   }
 }
 const play=await api('player/playurl?'+q+'&fnval=16');
 if(!(Math.abs(play?.timelength/1000-seconds)<3))throw unavailable();
 const audio=play.dash?.audio?.filter((s:{mimeType:string})=>s.mimeType==='audio/mp4')
   .sort((a:{bandwidth:number},b:{bandwidth:number})=>a.bandwidth-b.bandwidth)[0];
 if(!audio)throw unavailable();
 return {url,platform,seconds,audio:secureMedia(audio.baseUrl,['bilivideo.com','bilivideo.cn'])};
}

async function douyin(id:string,root:string):Promise<Source>{
 const {chromium}=await import('playwright-core');
 const executablePath=[process.env.CHIVES_VIDEO_BROWSER,resolve(root,'runtime/video-browser'),chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome','/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find((p):p is string=>!!p&&existsSync(p));
 if(!executablePath)throw new AppError(422,'video_browser','抖音需本机 Chrome 或 Chromium 读取匿名页面。也可粘贴口播稿。');
 const browser=await chromium.launch({executablePath:realpathSync(executablePath),chromiumSandbox:true,timeout:10000,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
 const url='https://www.douyin.com/video/'+id;
 try{
   const page=await browser.newPage({locale:'zh-CN',serviceWorkers:'block'});
   await page.route('**/*',route=>{
     const req=route.request(),u=new URL(req.url());
     const allowed=u.protocol==='https:'&&/(^|\.)(douyin\.com|douyinstatic\.com|bytedance\.com|bytegoofy\.com|bytedance\.net|bytednsdoc\.com|bytescm\.com)$/.test(u.hostname)
       &&(['document','script','stylesheet'].includes(req.resourceType())||u.pathname.includes('/aweme/detail'))
       &&!req.headers().range&&!/\.(mp4|m4s|ts|aac|m3u8|flv)\b|\/video\/tos/i.test(u.pathname);
     return allowed?route.continue():route.abort();
   });
   await page.addInitScript('HTMLMediaElement.prototype.play=async()=>{};window.MediaSource=undefined');
   const [resp]=await Promise.all([page.waitForResponse(async r=>{
     if(!r.url().includes('/aweme/detail')||new URL(r.url()).hostname!=='www.douyin.com')return false;
     try{return String((await r.json()).aweme_detail.aweme_id)===id;}catch{return false;}
   },{timeout:14000}),page.goto(url,{waitUntil:'commit',timeout:11000})]);
   const d=(await resp.json()).aweme_detail.video;
   const seconds=d.duration/1000;
   if(!Number.isFinite(seconds)||seconds<=0)throw unavailable();
   const platform='抖音';
   for(const row of (d.cla_info?.caption_infos??d.subtitle_infos??[]).slice(0,3)){
     try{
       const src=secureMedia(row.url,['douyinvod.com','douyinstatic.com','douyin.com']);
       const response=await fetch(src,{signal:AbortSignal.timeout(3500),redirect:'error'});
       if(!response.ok||!response.headers.get('content-type')?.startsWith('text/')||Number(response.headers.get('content-length'))>1000000){await response.body?.cancel();continue;}
       const text=transcript(parseVtt(await response.text()),seconds);
       return {platform,url,kind:'在线字幕',text};
     }catch{/* try a separate audio track */}
   }
   for(const entry of d.bit_rate_audio??[]){
     const a=entry.audio_meta;
     if(a?.media_type!=='audio'||a.fps!==0)continue;
     for(const candidate of [a.url_list?.main_url,...Object.values(a.url_list??{})]){
       if(typeof candidate!=='string')continue;
       try{return {url,platform,seconds,audio:secureMedia(candidate,['douyinvod.com'])};}catch{/* other CDN */}
     }
   }
   throw unavailable();
 }finally{await browser.close();}
}

export function parseVtt(text:string):Cue[]{
 const ms=(v:string)=>Math.round(v.replace(',','.').split(':').reduce((n,k)=>n*60+Number(k),0)*1000);
 return text.split(/\r?\n\s*\n/).flatMap(block=>{
   const match=block.match(/([\d:.,]+)\s+-->\s+([\d:.,]+)[^\n]*\n([\s\S]+)/);
   return match?[{start:ms(match[1]!),end:ms(match[2]!),text:match[3]!.replace(/<[^>]+>/g,'').trim()}]:[];
 });
}
export async function resolveVideo(url:URL,root:string):Promise<Source|undefined>{
 const signal=AbortSignal.timeout(14000);
 const host=url.hostname;
 if(host==='b23.tv'||host==='www.b23.tv'||host==='v.douyin.com'){
   const r=await fetch(url,{redirect:'manual',signal,credentials:'omit'});
   await r.body?.cancel();
   const location=r.headers.get('location');
   if(!location)throw unavailable();
   url=new URL(secureMedia(new URL(location,url).href,['douyin.com','iesdouyin.com','bilibili.com']));
 }
 const bv=url.pathname.match(/^\/video\/(BV[a-zA-Z0-9]{10})\/?$/)?.[1];
 if(bv&&url.hostname.endsWith('.bilibili.com')||bv&&url.hostname==='bilibili.com')return bili(bv,Number(url.searchParams.get('p')||1),signal);
 const id=url.pathname.match(/^\/(?:share\/)?video\/(\d+)\/?$/)?.[1]??url.searchParams.get('modal_id');
 if(id&&/^\d+$/.test(id)&&/(^|\.)(ies)?douyin\.com$/.test(url.hostname))return douyin(id,root);
 if(host==='b23.tv'||host==='www.b23.tv'||host==='v.douyin.com')throw unavailable();
}
