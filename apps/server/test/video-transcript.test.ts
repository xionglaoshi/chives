import {it,expect,vi} from 'vitest';
import {parseVtt,transcript,secureMedia} from '../src/ideas/video-source.js';
import {PublicMaterials} from '../src/ideas/strategy-reports.js';
import {readMaterial} from '../src/ideas/article.js';
it('requires time coverage and trusted secure media',()=>{
 const rows=parseVtt('WEBVTT\n\n00:00.000 --> 00:10.000\n量比大于一');
 expect(transcript(rows,10)).toContain('00:00–00:10');
 expect(()=>transcript(rows,120)).toThrow();
 expect(()=>secureMedia('https://bilivideo.com.example.org/audio',['bilivideo.com'])).toThrow();
});
it('uses anonymous subtitles before audio, preserving part and timestamps',async()=>{
 const calls:string[]=[];
 vi.stubGlobal('fetch',async(url:string,opts:RequestInit)=>{
   expect(opts.credentials).toBe('omit');
   calls.push(url);
   return Response.json(calls.length===1?{data:{bvid:'BV1sfMU6iESM',pages:[{}, {cid:22,duration:10}]}}:
    calls.length===2?{data:{subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'https://aisubtitle.hdslb.com/t.json'}]}}}:
    {body:[{from:0,to:10,content:'量比大于一'}]});
 });
 try{
   const result=await new PublicMaterials().read('a','https://www.bilibili.com/video/BV1sfMU6iESM/?p=2');
   expect(result.text).toContain('00:00–00:10');
   expect(calls[1]).toContain('cid=22');
   expect(calls).toHaveLength(3);
 }finally{vi.unstubAllGlobals();}
});
it('rejects summary-only video pages',async()=>{
 await expect(readMaterial('https://channels.weixin.qq.com/video/123',async()=>new Response('<div class="video-summary">'+'这里只是摘要'.repeat(20)+'</div>',{headers:{'content-type':'text/html'}}))).rejects.toThrow();
});
