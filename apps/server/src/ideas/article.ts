import {parse, type DefaultTreeAdapterMap} from 'parse5';
import {AppError} from '../errors.js';

const sites:Record<string,string[]>={
 '知乎':['www.zhihu.com','zhuanlan.zhihu.com','zhihu.com'],
 '东方财富':['guba.eastmoney.com','caifuhao.eastmoney.com','finance.eastmoney.com','wap.eastmoney.com','emcreative.eastmoney.com','stock.eastmoney.com','fund.eastmoney.com'],
 '雪球':['xueqiu.com','www.xueqiu.com','xqdoc.imedao.com'],
 '今日头条':['www.toutiao.com','m.toutiao.com','toutiao.com','m.toutiaoimg.com','toutiao.cn','www.toutiao.cn','v.toutiao.com'],
 '微信公众号':['mp.weixin.qq.com'],
 '微信视频号':['channels.weixin.qq.com','weixin.qq.com'],
 '小红书':['www.xiaohongshu.com','xiaohongshu.com','xhslink.com','www.xhslink.com'],
 '抖音':['www.douyin.com','v.douyin.com','m.douyin.com','www.iesdouyin.com','iesdouyin.com'],
 '哔哩哔哩':['www.bilibili.com','m.bilibili.com','bilibili.com','b23.tv','www.b23.tv']
};
const platforms=new Map(Object.entries(sites).flatMap(([name,hosts])=>hosts.map(host=>[host,name] as const)));
const fallback='未读到公开正文、文字稿或字幕。请粘贴原文或上传有权使用的文字材料。';
const unreadable=()=>new AppError(422,'idea_content',fallback);
type Kind='公开正文'|'在线字幕'|'文字稿'|'平台摘要';
export type Material={url:string;platform:string;kind:Kind;text:string};
function safe(value:string){
 const u=new URL(value);
 if(u.protocol!=='https:'||u.username||u.password||u.port)throw unreadable();
 u.hash='';
 return u;
}
export function publicAddress(value:string){
 let url:URL;
 try{url=safe(value.trim());}catch{throw unreadable();}
 if(!platforms.has(url.hostname))throw new AppError(422,'idea_origin','仅支持指定平台公开 HTTPS 链接。'+fallback);
 const keep=({'微信公众号':['__biz','mid','idx','sn'],'哔哩哔哩':['p'],'微信视频号':['id','object_id','exportkey'],
  '抖音':['modal_id'],'小红书':['xsec_token','xsec_source'],'今日头条':['group_id','item_id']} as Record<string,string[]>)[platforms.get(url.hostname)!]??[];
 for(const key of new Set(url.searchParams.keys()))if(!keep.includes(key))url.searchParams.delete(key);
 return url;
}
function usable(value:string){
 const text=value.replace(/[\u200b\uFEFF\r]/g,'').replace(/[ \t]+/g,' ').replace(/\n\s*\n/g,'\n').trim();
 if(text.length<30||text.length>48000||/登录后|已删除|验证码|访问受限|请先登录|内容已被发布者删除|访问环境异常|安全验证|请在客户端打开/.test(text))throw unreadable();
 return text;
}
type Node=DefaultTreeAdapterMap['node'];
function attr(n:Node,key:string){return 'attrs' in n?n.attrs.find(a=>a.name===key)?.value??'':'';}
const excluded=/^(style|script|noscript|nav|aside|footer|header|title|h[1-6]|template|button|iframe|svg|form|audio)$/;
function body(n:Node,depth=0):string{
 if(depth>100||excluded.test(n.nodeName)||/^(comments?|related|recommendations?)\b/.test(attr(n,'class')))return '';
 if('value' in n)return n.value;
 return ('childNodes' in n?n.childNodes.map(c=>body(c,depth+1)).join(''):'')+(/^(p|li|br|div|section)$/.test(n.nodeName)?'\n':'');
}
function extract(html:string,url?:URL){
 const article:Node[]=[],specific:Node[]=[],spoken:string[]=[],summaries:string[]=[],tracks:string[]=[],structured:string[]=[];
 const site=url&&platforms.get(url.hostname);
 let video=!!url&&(site==='微信视频号'||/\/(?:video|videos|cheese|bangumi|short-video)\//i.test(url.pathname)||url.searchParams.has('modal_id'));
 let cid='',bvid=url?.pathname.match(/\/(BV[a-z\d]{10})(?:\/|$)/i)?.[1]??'';
 const selectors:Record<string,string[]>={'知乎':['Post-RichText','RichContent-inner'],'微信公众号':['js_content'],
  '雪球':['article__bd','article__content','status-content'],'东方财富':['ContentBody','post_content','article-body','article-content','post_body'],
  '今日头条':['article-content','article-content-wrap','article-detail'],'小红书':['detail-desc','note-text'],'哔哩哔哩':['read-article-holder']};
 function visit(n:Node,depth:number){
   if(depth>100)return;
   const tag=n.nodeName,id=attr(n,'id'),classes=attr(n,'class').split(/\s+/);
   if(tag==='script'&&'childNodes' in n){
     const raw=n.childNodes.map(v=>'value' in v?v.value:'').join('');
     if(raw.length>1500000)return;
     if(site==='小红书'&&/"type"\s*:\s*"video"/.test(raw.slice(0,14000)))video=true;
     if(site==='哔哩哔哩'&&raw.includes('__INITIAL_STATE__')&&raw.includes('"videoData"')){
       const data=raw.match(/"videoData"\s*:\s*(\{.+)/)?.[1]??'';
       const part=Number(url?.searchParams.get('p')||1);
       const pages=data.match(/"pages"\s*:\s*(\[[^\]]+\])/)?.[1];
       try{cid=String(JSON.parse(pages??'[]')[part-1]?.cid??'');}catch{/* no unambiguous part */}
       if(!cid&&part===1)cid=data.match(/"cid"\s*:\s*(\d+)/)?.[1]??'';
     }
     if(attr(n,'type')==='application/ld+json'||id==='RENDER_DATA'||id==='__NEXT_DATA__'||id==='__UNIVERSAL_DATA_FOR_REHYDRATION__'){
       try{
         const json=JSON.parse(id==='RENDER_DATA'?decodeURIComponent(raw):raw);
         const detail=json?.props?.pageProps?.videoInfo??json?.props?.pageProps?.articleInfo??json?.aweme?.detail??json?.aweme_detail;
         const primary=Array.isArray(json)?json:json?.['@graph']??[json];
         for(const v of [...primary,detail]){
           if(v?.video||v?.videoId||v?.aweme_type===0)video=true;
           const rows=v?.video?.subtitleInfos??v?.video?.subtitle_infos;
           if(Array.isArray(rows))for(const r of rows)if(typeof r?.url==='string')tracks.push(r.url);
           if(typeof v?.video_summary==='string')summaries.push(v.video_summary);
           if(v?.['@type']==='VideoObject')video=true;
           if(typeof v?.transcript==='string')spoken.push(v.transcript);
           if(typeof v?.articleBody==='string')structured.push(v.articleBody);
           if(typeof v?.videoSummary==='string')summaries.push(v.videoSummary);
         }
       }catch{/* inactive or unsupported structured data */}
     }
     return;
   }
   if(excluded.test(tag))return;
   if(tag==='track'&&['captions','subtitles'].includes(attr(n,'kind'))&&attr(n,'src'))tracks.push(attr(n,'src'));
   if(tag==='link'&&attr(n,'type')==='text/vtt'&&attr(n,'href'))tracks.push(attr(n,'href'));
   if(tag==='video'&&site&&['抖音','小红书','哔哩哔哩','今日头条'].includes(site))video=true;
   if(tag==='article')article.push(n);
   if(site&&selectors[site]?.some(k=>id===k||classes.includes(k)))specific.push(n);
   if([id,...classes,attr(n,'itemprop')].some(k=>/^(?:video-)?(?:transcript|subtitle-text|video-transcript|caption-text)$/.test(k)))spoken.push(body(n));
   if([id,...classes].some(k=>/^(?:video-summary|ai-summary-content|video-ai-summary)$/.test(k)))summaries.push(body(n));
   if('childNodes' in n)for(const child of n.childNodes)visit(child,depth+1);
 }
 visit(parse(html),0);
 function pick(texts:string[],kind:Kind){
   if(texts.length===1)try{return {text:usable(texts[0]!),kind};}catch{/* try another explicit representation */}
 }
 const section=specific.length?specific:article;
 const written=section.length===1?pick([body(section[0]!)],'公开正文'):undefined;
 const content=pick(spoken,'文字稿')??(video?undefined:pick(structured,'公开正文')??written)??pick(summaries,'平台摘要');
 return {content,tracks,bvid,cid};
}
export function articleText(html:string){
 const result=extract(html).content;
 if(!result)throw unreadable();
 return result.text;
}
async function read(url:URL,request:typeof fetch,signal:AbortSignal,kind:'page'|'track'|'api'){
 const accept=kind==='page'?'text/html':kind==='api'?'application/json':'text/vtt, application/json, text/plain';
 const res=await request(url,{credentials:'omit',redirect:'manual',signal,headers:{accept,'accept-language':'zh-CN,zh;q=0.9'}});
 const type=res.headers.get('content-type')?.toLowerCase()??'';
 const limit=kind==='page'?3000000:1000000;
 if(kind==='page'&&res.status>=300&&res.status<400){
   await res.body?.cancel();
   const location=res.headers.get('location');
   if(!location)throw unreadable();
   return {redirect:publicAddress(new URL(location,url).href),text:''};
 }
 if(!res.ok||!res.body||!accept.split(', ').some(x=>type.split(';')[0]?.trim()===x)||Number(res.headers.get('content-length'))>limit){
   await res.body?.cancel();throw unreadable();
 }
 const reader=res.body.getReader(),decoder=new TextDecoder(/gbk|gb2312|gb18030/i.test(type)?'gb18030':'utf-8');
 let text='',bytes=0;
 try{
   for(;;){
     const chunk=await reader.read();if(chunk.done)break;
     bytes+=chunk.value.length;if(bytes>limit)throw unreadable();
     text+=decoder.decode(chunk.value,{stream:true});
   }
   return {text:text+decoder.decode()};
 }finally{await reader.cancel();}
}
function subtitle(raw:string){
 if(raw.trimStart().startsWith('{')){
   const rows=JSON.parse(raw).body;
   if(!Array.isArray(rows))throw unreadable();
   return usable(rows.map(x=>typeof x?.content==='string'?x.content:'').join('\n'));
 }
 if(!/^\s*WEBVTT/.test(raw)||!raw.includes('-->'))throw unreadable();
 return usable(raw.split(/\r?\n\r?\n/).filter(x=>x.includes('-->')).map(x=>x.split('-->')[1]?.split('\n').slice(1).join(' ')).join('\n').replace(/<[^>]+>/g,''));
}
export async function readMaterial(value:string,request=fetch,signal=AbortSignal.timeout(10000)):Promise<Material>{
 try{
   let url=publicAddress(value);
   for(let i=0;i<5;i++){
     const page=await read(url,request,signal,'page');
     if(page.redirect){url=page.redirect;continue;}
     const {content,tracks,bvid,cid}=extract(page.text,url);
     const platform=platforms.get(url.hostname)!;
     const origin=new URL(url);for(const key of ['xsec_token','exportkey'])origin.searchParams.delete(key);
     const base={url:origin.href,platform};
     if(content&&content.kind!=='平台摘要')return {...base,...content};
     try{
       if(!tracks.length&&platform==='哔哩哔哩'&&bvid&&/^\d+$/.test(cid)){
         const api=new URL('https://api.bilibili.com/x/player/v2?bvid='+bvid+'&cid='+cid);
         const data=JSON.parse((await read(api,request,signal,'api')).text);
         const list=data?.data?.subtitle?.subtitles;
         if(Array.isArray(list))tracks.push((list.find(t=>/zh/.test(t.lan))??list[0])?.subtitle_url);
       }
       const src=tracks[0];
       if(src){
         const track=safe(new URL(src,url).href);
         if((track.origin===url.origin&&/\.vtt$/i.test(track.pathname))||
           (platform==='哔哩哔哩'&&['aisubtitle.hdslb.com','i0.hdslb.com','subtitle.bilibili.com'].includes(track.hostname)&&/\.json$/i.test(track.pathname)))
           return {...base,text:subtitle((await read(track,request,signal,'track')).text),kind:'在线字幕'};
       }
     }catch{/* platform summary only if explicitly published */}
     if(content)return {...base,...content};
     break;
   }
 }catch(e){if(e instanceof AppError)throw e;}
 throw unreadable();
}
export async function article(value:string,request=fetch){
 const {url,text}=await readMaterial(value,request);
 return {url,text};
}
