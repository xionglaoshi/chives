import {AppError} from '../errors.js';

const domains=new Set(['www.douyin.com','v.douyin.com','www.xueqiu.com','xueqiu.com','guba.eastmoney.com','caifuhao.eastmoney.com','finance.eastmoney.com']);
const fallback='未取得公开正文。请粘贴正文，或导入有权使用的本机视频、截图或字幕。';
export function publicAddress(value:string){
 const url=new URL(value);
 if(url.protocol!=='https:'||url.username||url.password||url.port||!domains.has(url.hostname))
   throw new AppError(422,'idea_origin','仅支持指定平台公开 HTTPS 链接。'+fallback);
 url.hash='';url.search='';
 return url;
}
export function articleText(html:string){
 // Only accept explicit article markup. Do not evaluate scripts or assume metadata is a transcript.
 const clean=html.replace(/<(script|style|noscript|nav|aside|footer|header|title|h[1-6]|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ');
 if((clean.match(/<article\b/gi)??[]).length!==1)
   throw new AppError(422,'idea_content',fallback);
 const body=/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i.exec(clean)?.[1];
 const text=body?.replace(/<\/?(?:p|li|br|div)\b[^>]*>/gi,'\n').replace(/<[^>]+>/g,'')
  .replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')
  .replace(/[ \t]+/g,' ').replace(/\n\s*\n/g,'\n').trim();
 if(!text||text.length<30||text.length>24000||/登录后|已删除|验证码|访问受限/.test(text))
   throw new AppError(422,'idea_content',fallback);
 return text;
}
export async function article(value:string,request=fetch){
 try{
   let url=publicAddress(value);
   const signal=AbortSignal.timeout(8000);
   for(let i=0;i<3;i++){
     const res=await request(url,{credentials:'omit',redirect:'manual',signal,headers:{accept:'text/html'}});
     if(res.status>=300&&res.status<400){
       await res.body?.cancel();
       const location=res.headers.get('location');
       if(!location)break;
       url=publicAddress(new URL(location,url).href);continue;
     }
     if(!res.ok||!res.body||!res.headers.get('content-type')?.startsWith('text/html')){await res.body?.cancel();break;}
     const reader=res.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
     let html='',bytes=0;
     try{
       for(;;){
         const {done,value}=await reader.read();if(done)break;
         bytes+=value.length;if(bytes>1000000)throw Error();
         html+=decoder.decode(value,{stream:true});
       }
       return {url:url.href,text:articleText(html+decoder.decode())};
     }finally{await reader.cancel();}
   }
 }catch(e){if(e instanceof AppError)throw e;}
 throw new AppError(422,'idea_content',fallback);
}
