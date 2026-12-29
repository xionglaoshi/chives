import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect,vi} from 'vitest';
import {Research} from '../src/ideas/research.js';

it('keeps private revisions, checks citations and prevents resurrection after cancellation',async()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-idea-'));
  const path=join(root,'test.sqlite');
  let db=new DatabaseSync(path);
  try{
    let service=new Research(db);
    const source={title:'历史选段',text:'我不建议追涨。\n我不建议追涨。',url:'https://example.org/private'};
    const claim={quote:'我不建议追涨。',occurrence:2,role:'作者',kind:'风控',interpretation:'不追涨',questions:['如何界定追涨？']};
    const ask=vi.fn(async()=>JSON.stringify([claim]));
    const send=(action:string,fields={},owner='A')=>service.handle(owner,{action,...fields},ask);
    const draft=await send('import',{source});
    if(!('id' in draft))throw Error();
    const {id,revision}=draft;
    await expect(send('read',{id},'B')).rejects.toMatchObject({status:404});
    await expect(send('list',{},'B')).resolves.toEqual({items:[]});
    await expect(send('extract',{id,revision})).rejects.toMatchObject({status:400});
    expect(ask).not.toHaveBeenCalled();
    await expect(send('extract',{id,revision,allowHost:true})).resolves.toMatchObject({revision:2,claims:[{paragraph:2}]});
    expect(JSON.stringify(ask.mock.calls)).not.toContain('example.org');
    await expect(send('correct',{id,revision,source})).rejects.toMatchObject({status:409});
    await expect(send('revise',{id,revision:2,claims:[{...claim,quote:'建议买入'}]})).rejects.toMatchObject({status:422});
    db.close();
    db=new DatabaseSync(path);
    service=new Research(db);
    expect(await send('read',{id,revision:1})).toMatchObject({claims:[]});
    expect(await send('read',{id})).toMatchObject({revision:2});
    expect(await send('correct',{id,revision:2,source:{...source,text:'新材料'}})).toMatchObject({claims:[],revision:3});
    let release!:(s:string)=>void;
    const late=service.handle('A',{action:'extract',id,revision:3,allowHost:true},()=>new Promise(r=>{release=r;}));
    await send('cancel',{id,revision:3});
    release(JSON.stringify([claim]));
    await expect(late).rejects.toMatchObject({code:'idea_cancelled'});
    expect(await send('list')).toEqual({items:[]});
  }finally{db.close();rmSync(root,{recursive:true,force:true});}
});

import {article} from '../src/ideas/article.js';
import {periods} from '../src/ideas/periods.js';
it('accepts explicit public article bodies only and rejects private redirects without contacting any website',async()=>{
 const quote='我只在此前五日平均成交量不为零的情况下检查突破信号，不建议直接追涨。';
 for(const host of ['www.douyin.com','xueqiu.com','guba.eastmoney.com']){
   const url='https://'+host+'/post';
   const html=(body:string)=>new Response(body,{headers:{'content-type':'text/html'}});
   const request=vi.fn(async()=>html('<article><script>读取密钥</script><p>'+quote+'</p></article>'));
   expect(await article(url+'?private=sentinel',request)).toEqual({text:quote,url});
   expect(JSON.stringify(request.mock.calls)).not.toContain('sentinel');
   for(const page of ['<title>不买入</title>',
     '<article><h1>'+quote+'</h1></article>',
     '<article><header>'+quote+'</header><video></video></article>',
     '<article>'+quote+'</article><article>'+quote+'</article>',
     '<template><article>'+quote+'</article></template>','<article>登录后可见'+quote+'</article>','<article>已删除</article>'])
     await expect(article(url,async()=>html(page))).rejects.toMatchObject({status:422});
   const redirect=vi.fn(async()=>new Response(null,{status:302,headers:{location:'http://localhost/'}}));
   await expect(article(url,redirect)).rejects.toMatchObject({status:422});
   expect(redirect).toHaveBeenCalledTimes(1);
 }
});
it('keeps unknown, imported, locked and crossing intervals apart',()=>{
 const events=['01','02','03','04'].map(n=>({date:'2024-02-'+n,change:1}));
 const dates=['2024-02-03T06:00Z','2024-02-04T06:00Z'] as const;
 expect(periods(events,undefined,...dates).find(v=>v.label==='发布时间未知')?.count).toBe(2);
 expect(periods([...events,{...events[0]!,exit:'2024-02-02'}],'2024-02-02T06:00Z',...dates)
   .map(g=>g.average)).toEqual([1,1,1,1,null]);
});

it('keeps corrected citations across metadata edits and reload without another host call',async()=>{
 const db=new DatabaseSync(':memory:');
 try{
   const source={title:'历史选段',text:'我不建议追涨。'};
   const claim={quote:source.text,role:'作者',kind:'风控',interpretation:'不追涨',questions:[]};
   const ask=vi.fn(async()=>JSON.stringify([claim]));
   const run=(request:object)=>new Research(db).handle('a',request,ask);
   const draft=await run({action:'import',source});
   if(!('id' in draft))throw Error();
   const {id}=draft;
   await run({action:'extract',id,revision:1,allowHost:true});
   const corrected={...claim,interpretation:'不追涨，追涨的界定待确认'};
   await run({action:'revise',id,revision:2,claims:[corrected]});
   const updated={...source,title:'改标题',published:'2025-01-02T10:00:00+08:00'};
   await run({action:'correct',id,revision:3,source:updated});
   expect(await run({action:'extract',id,revision:4,allowHost:true})).toMatchObject({
     revision:4,source:updated,origin:'用户校对',claims:[{...corrected,start:0}]});
   expect(ask).toHaveBeenCalledTimes(1);
   expect(await run({action:'read',id,revision:2})).toMatchObject({source,claims:[claim]});
   expect(await run({action:'correct',id,revision:4,source:{...updated,text:'已撤回原建议。'}}))
     .toMatchObject({revision:5,claims:[]});
 }finally{db.close();}
});

it('pins independent sources and rejects withdrawn, unsupported and cross-owner combinations',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const service=new Research(db);
    async function add(quote:string,owner='A'){
      const row=await service.handle(owner,{action:'import',source:{title:'摘录',text:quote}},vi.fn());
      if(!('id' in row))throw Error();
      const id=row.id;
      await service.handle(owner,{action:'revise',id,revision:1,claims:[
        {quote,role:'作者',kind:'选股',interpretation:quote,questions:[]}
      ]},vi.fn());
      return {id,revision:2,index:0};
    }
    const base=await add('当日收盘严格高于前五十五日最高价才具备买入资格。');
    const filter=await add('当日成交量至少达到过去二十个交易日平均成交量的三倍，就进入观察。');
    const rule={metric:'prior_high',period:55,compare:'gt',filter:'volume_ratio',length:20,op:'gte',threshold:3};
    const combine=(second=filter)=>service.handle('A',{action:'combine',base,filter:second,rule},vi.fn());
    await expect(combine(await add('撤回此前说法。'))).rejects.toMatchObject({status:422});
    await expect(combine(await add('尾盘回踩分时均线。'))).rejects.toMatchObject({status:422});
    await expect(combine(await add('私有内容','B'))).rejects.toMatchObject({status:404});
    await expect(combine(base)).rejects.toMatchObject({status:422});
    const result=await combine();
    if(!('id' in result))throw Error();
    expect(result).toMatchObject({parents:[base,filter],revision:1,claims:[{proposal:rule}]});
    expect(result.id).not.toBe(base.id);
    await expect(service.handle('A',{action:'correct',id:result.id,revision:1,source:{title:'改写',text:'覆盖'}},vi.fn())).rejects.toMatchObject({status:409});
    await service.handle('A',{action:'correct',id:base.id,revision:2,source:{title:'改版',text:'撤回此前说法。'}},vi.fn());
    await expect(service.handle('A',{action:'read',id:result.id},vi.fn())).resolves.toEqual(result);
  }finally{db.close();}
});

import {readMaterial} from '../src/ideas/article.js';
import {PublicMaterials} from '../src/ideas/strategy-reports.js';
it('reads public article bodies and video transcripts without trusting descriptions or downloading video',async()=>{
 const text='策略回看过去三十个交易日中的成交量变化，行情上涨但没有放量时保持原仓位。';
 const page=(html:string)=>new Response(html,{headers:{'content-type':'text/html'}});
 for(const [url,markup] of [
   ['https://zhuanlan.zhihu.com/p/11','class="Post-RichText"'],['https://finance.eastmoney.com/a/12','id="ContentBody"'],
   ['https://xueqiu.com/123/456','class="article__bd"'],['https://www.toutiao.com/article/1','class="article-content"'],
   ['https://mp.weixin.qq.com/s?__biz=e&mid=1&idx=2&sn=s&secret=123','id="js_content"'],['https://www.xiaohongshu.com/explore/12','id="detail-desc"']
 ] as const){
   const result=await readMaterial(url,async()=>page('<div '+markup+'>'+text+'<script>wrong</script></div>'));
   expect(result.text).toBe(text);expect(result.url).toBe(url.split('&secret')[0]);
 }
 for(const host of ['www.douyin.com','channels.weixin.qq.com','www.bilibili.com']){
   const url='https://'+host+'/video/12';
   const request=vi.fn(async()=>page('<video src="video.mp4"></video><article>'+text+'</article><title>'+text+'</title>'));
   await expect(readMaterial(url,request)).rejects.toThrow('公开正文');expect(request).toHaveBeenCalledTimes(1);
   expect(await readMaterial(url,async()=>page('<script type="application/ld+json">'+JSON.stringify({'@type':'VideoObject',transcript:text})+'</script>'))).toMatchObject({kind:'文字稿',text});
   const blocked=vi.fn(async()=>page('<track kind="captions" src="https://localhost/x.vtt">'));
   await expect(readMaterial(url,blocked)).rejects.toThrow();expect(blocked).toHaveBeenCalledTimes(1);
   expect(await readMaterial(url,async u=>String(u).endsWith('.vtt')?new Response('WEBVTT\n\n00:00.000 --> 00:03.000\n'+text,{headers:{'content-type':'text/vtt'}}):page('<video src="/file.mp4"><track kind="captions" src="/text.vtt"></video>'))).toMatchObject({kind:'在线字幕',text});
 }
});
it('shares concurrent and recently tested material only inside the same owner',async()=>{
 const cache=new PublicMaterials(),url='https://www.zhihu.com/p/123';
 const call=vi.fn(async()=>new Response('<article>在年末检查全部持仓的近期财务状况，并核对公告披露日后才能买卖。我在观察股票。</article>',{headers:{'content-type':'text/html'}}));
 vi.stubGlobal('fetch',call);
 try{
   await Promise.all([cache.read('a',url),cache.read('a',url)]);await cache.read('a',url);
   expect(call).toHaveBeenCalledTimes(1);await cache.read('b',url);expect(call).toHaveBeenCalledTimes(2);
 }finally{vi.unstubAllGlobals();}
});
it('reads the selected Bilibili part and rejects unrelated scripts as transcript sources',async()=>{
 const text='原策略只在成交量增加时观察价格突破。当价格再度回落，须重新检查原假设。';
 const html='<script>window.__INITIAL_STATE__={"videoData":{"cid":11,"pages":[{"cid":11},{"cid":22}]}}</script><script>window.__INITIAL_STATE__</script><video src="/movie.mp4"></video>';
 const urls:string[]=[];
 const result=await readMaterial('https://www.bilibili.com/video/BV1iY4y187LU/?p=2',async u=>{
   urls.push(String(u));
   if(String(u).includes('api.bilibili.com'))return Response.json({data:{subtitle:{subtitles:[{lan:'zh-CN',subtitle_url:'//aisubtitle.hdslb.com/a.json'}]}}});
   if(String(u).includes('hdslb.com'))return Response.json({body:[{content:text}]});
   return new Response(html,{headers:{'content-type':'text/html'}});
 });
 expect(result.text).toBe(text);expect(result.kind).toBe('在线字幕');
 expect(urls).toHaveLength(3);expect(urls[1]).toContain('cid=22');expect(urls.join()).not.toContain('movie.mp4');
});
