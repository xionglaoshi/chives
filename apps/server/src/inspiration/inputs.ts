import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Store} from '../store/index.js';
import type {UserArchive} from '../settings/user-archive.js';
import {fields,portfolioFields} from '../dashboard/desk-inputs.js';
import {callGateway} from '../dashboard/gateway.js';
import {beijingDay,type Brief,type Fact,type Role} from './service.js';
import type {Bar} from '../watches/indicators.js';

type SourceOptions={cache?:string;store:Store;data:string;gateway:string;archive:UserArchive;mayRead:(r:Role)=>boolean;
  portfolio:()=>boolean;ledger:()=>Promise<unknown>;watchlist:()=>{name:string;code:string}[];
  wave?:()=>import("../api/protocol.js").WaveDay|undefined;news:()=>Promise<unknown>;boards:()=>Promise<unknown>};
const shortId=(text:string)=>createHash('sha256').update(text).digest('hex').slice(0,20);
const rows=(v:unknown)=>Array.isArray(v)?v.map(fields):[];
function time(s:unknown){
  const value=String(s??'');
  return /^\d{4}-\d\d-\d\d$/.test(value)?value+'T00:00:00+08:00':
    /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d)?$/.test(value)?value.replace(' ','T')+'+08:00':value;
}
function fact(text:string,at:unknown,source:string,url?:unknown,story?:string):Fact{
  return {id:shortId(source),text:text.slice(0,1200),at:time(at),...(typeof url==='string'&&/^https?:\/\//i.test(url)?{url}:{}),...(story?{story}:{})};
}
export function liveBriefs(o:SourceOptions){
  // Concurrent roles in one evaluation share public requests. Only public security codes leave the device.
  let period=-1;const shared=new Map<string,Promise<unknown>>();
  function once<T>(key:string,load:()=>Promise<T>):Promise<T>{
    if(!shared.has(key))shared.set(key,load());return shared.get(key) as Promise<T>;
  }
  return async function brief(bot:Role,now:Date):Promise<Brief>{
    const minute=Math.floor(+now/60000);
    if(minute!==period){period=minute;shared.clear();}
    const personal=o.mayRead(bot),portfolio=o.portfolio()&&personal;
    const user=personal?o.store.db.prepare("SELECT content,created_at FROM messages WHERE bot_id=? AND role='user' AND created_at<=? ORDER BY seq DESC LIMIT 10").all(bot,now.toISOString()):[];
    const context:Record<string,unknown>={recentConversation:user.map(r=>String(r.content).slice(0,450))};
    if(personal){
      const files=o.archive.contextFiles();
      context.recent=(files['recent-memory.md']??'').slice(-2700);
      const relevant:Record<Role,string[]>={cef:['primary_investment_goal','preferred_return_drivers'],ceo:['primary_investment_goal','investment_capital_band'],cio:['preferred_return_drivers','required_valuation_discount_pct'],
        hqr:['drawdown_review_pct','liquidity_floor_pct'],cro:['liquidity_floor_pct','drawdown_review_pct','max_single_position_pct'],mmo:['monitoring_availability','stated_exit_basis'],analyst:['firsthand_industries','source_verification_skill']};
      context.attributes=o.archive.attributes(relevant[bot]??['primary_investment_goal']);
      try{context.instructions=readFileSync(join(o.data,'user/preferences/instructions.md'),'utf8').slice(-1300);}catch{/* no user instructions */}
    }
    const holdings=portfolio?portfolioFields(await once('ledger',o.ledger).catch(()=>null),bot):null;
    const watch=portfolio?o.watchlist():[];
    context.positions=holdings;context.watchlist=watch.map(({name,code})=>({name,code}));
    const pool=[...new Map([...(holdings?.positions??[]),...watch].map(p=>[p.code,{code:p.code,name:p.name}])).values()];
    const facts:Fact[]=[],discover:{code:string;name:string}[]=[];
    if(personal){
      const recent=o.store.db.prepare(`SELECT id,created_at,content FROM messages WHERE bot_id=? AND role='bot'
       AND created_at<=? AND coalesce(json_extract(meta,'$.source'),'')!='inspiration' ORDER BY seq DESC LIMIT 8`).all(bot,now.toISOString());
      context.recentAnswers=recent.map(r=>String(r.content).slice(0,350));
      if(bot==='advisor'){
       for(const m of o.store.db.prepare(`SELECT id,created_at,content FROM messages WHERE bot_id='advisor'
        AND json_extract(meta,'$.source')='meeting-minutes' AND created_at<=? ORDER BY seq DESC LIMIT 3`).all(now.toISOString()))
        facts.push(fact('已归档会议纪要 '+String(m.content),m.created_at,'meeting:'+m.id));
      }
    }
    if(o.cache&&['advisor','cef','cio','cro'].includes(bot)){
      const path=join(o.cache,'marketdata','macro.sqlite');
      const observations=await once('macro',async()=>{
       const db=new DatabaseSync(path,{readOnly:true});
       try{return db.prepare(`SELECT o.*,r.url,r.publisher FROM observations o JOIN releases r USING(indicator_id,period)
        WHERE o.data_status='ok' AND o.value IS NOT NULL AND julianday(o.observed_at)<=julianday(?)
        AND julianday(o.published_at)<=julianday(?) AND julianday(r.published_at)<=julianday(?)
        ORDER BY o.published_at DESC,o.observed_at DESC LIMIT 12`).all(...Array(3).fill(now.toISOString()));}
       finally{db.close();}
      }).catch(()=>[]);
      for(const m of observations)facts.push(fact([m.publisher,m.period,m.label,m.series_key,m.value,m.unit,'本机采集于',m.observed_at].join(' '),m.published_at,'macro:'+m.indicator_id+':'+m.series_key+':'+m.period,m.url));
    }
    const news=fields(await once('news',o.news).catch(()=>null));
    for(const group of Object.values(news))for(const item of rows(fields(group).entries).slice(0,12)){
      if(!item.url||!item.title)continue;
      if((bot==='mmo'||bot==='analyst')&&!pool.some(p=>String(item.title).includes(p.name)||String(item.title).includes(p.code.slice(0,6))))continue;
      facts.push(fact(String(item.source)+'新闻标题：'+item.title,item.publishedAt||item.day,'news:'+item.url,item.url));
    }
    if(bot==='advisor'&&portfolio){
      for(const row of o.store.db.prepare(`SELECT code,summary,created_at FROM technical_events
        WHERE created_at BETWEEN ? AND ? AND delivered=1 ORDER BY created_at DESC LIMIT 15`)
        .all(new Date(+now-86400000).toISOString(),now.toISOString())){
        if(pool.some(sec=>sec.code===row.code))facts.push(fact(String(row.summary),row.created_at,'technical:'+row.code+':'+row.created_at));
      }
    }
    if(bot==='mmo'&&personal){
      const start=new Date(Date.parse(beijingDay(now)+'T00:00:00+08:00')-2*86400000).toISOString();
      if(portfolio&&pool.length){
        const enabled=o.store.watches.list({status:'active'}).filter(w=>w.botId==='mmo'&&
          Date.parse(w.expiresAt)>+now&&o.store.settings.get('watch.pause:'+w.id)!==true);
        const technical=new Set(o.store.db.prepare(`SELECT code FROM technical_watches
          WHERE removed=0 AND enabled=1 AND (manual=1 OR held=1)`).all().map(r=>String(r.code)));
        const covered=new Set(enabled.map(w=>w.code));
        const gaps=pool.filter(s=>!technical.has(s.code)&&!covered.has(s.code));
        const text='总顾问本机配置核对，登记持仓和自选去重共'+pool.length+'只，其中'+
          pool.filter(s=>technical.has(s.code)).length+'只启用技术盯盘，'+
          pool.filter(s=>covered.has(s.code)).length+'只设有未暂停且未到期的条件盯盘，两类均未配置'+gaps.length+'只。'+
          (gaps.length?'缺口示例：'+gaps.slice(0,5).map(s=>s.name+' '+s.code).join('、')+'。':'')+
          '仅表示配置，不证明行情在线或某只股票必须增设提醒。';
        facts.push(fact(text,now.toISOString(),'monitoring:'+shortId(text),undefined,'mmo:coverage'));
        context.monitoringRules=enabled.filter(w=>pool.some(s=>s.code===w.code)).slice(0,30)
          .map(w=>({code:w.code,label:w.label,expiresAt:w.expiresAt}));
      }
      const counts=o.store.db.prepare(`SELECT kind,count(*) total,count(DISTINCT title) topics,max(createdAt) latest
        FROM watch_inbox WHERE botId='mmo' AND createdAt BETWEEN ? AND ? GROUP BY kind`).all(start,now.toISOString());
      for(const r of counts)facts.push(fact('本机盯盘收件箱自北京时间'+beijingDay(new Date(start))+'起，'+
        (r.kind==='analysis'?'技术收线':'条件触发')+'共'+r.total+'条，按标题去重后'+r.topics+'种。条数不等于误报数。',r.latest,'watch-volume:'+r.kind+':'+r.latest,undefined,'watch-volume:'+r.kind));
    }
    if(bot==='hqr'||bot==='advisor'){
      const board=o.wave?.();
      if(board){
        const stamp=board.date+'T15:00:00+08:00';
        facts.push(fact('主升浪已发布快照 '+board.date+'，日线覆盖'+board.coverage.valid+'/'+board.coverage.expected+'，精选'+board.picks.length+'只。仅代表筛选结果。',stamp,'wave:'+board.date));
        for(const stock of board.stocks.filter(s=>board.picks.includes(s.code))){
          facts.push(fact('主升浪 '+board.date+' '+stock.code+' '+stock.name+' '+stock.category+' '+stock.reason,stamp,'wave:'+board.date+':'+stock.code));
        }
      }
    }
    if(bot==='cio'||bot==='advisor'){
      const boards=fields(await once('boards',o.boards).catch(()=>null));
      for(const [id,value] of Object.entries(fields(boards.boards))){
        if(Array.isArray(boards.retained)&&boards.retained.includes(id))continue;
        const board=fields(value);
        for(const r of rows(board.rows).slice(0,3)){
          const stamp=Date.parse(time(r.disclosed||board.asOf));
          if(Number.isFinite(stamp)&&stamp<=+now&&stamp>+now-3*86400000&&typeof r.code==='string'&&r.name)discover.push({code:r.code,name:String(r.name)});
          facts.push(fact(String(board.title)+'：'+JSON.stringify({name:r.name,code:r.code,metric:r.metric,why:r.why}),
            r.disclosed||board.asOf,'rank:'+id+':'+r.code,r.url||board.url,id+':'+r.code));
        }
      }
    }
    for(const r of user.slice(0,4)){
      facts.push(fact('用户原话：'+String(r.content).slice(0,400),r.created_at,'user:'+r.created_at));
    }
    const offset=Math.floor(+now/3600000)%Math.max(pool.length,1);
    const selected=Array.from({length:Math.min(4,pool.length)},(_,i)=>pool[(i+offset)%pool.length]!);
    if(personal){
      const theme:Record<Role,string>={cef:'宏观',ceo:'待办',cio:'研究委托',cro:'风险',hqr:'回测',mmo:'确认',analyst:'待核实'};
      const queries=[theme[bot],...selected.slice(0,2).map(sec=>sec.name)].filter(Boolean);
      context.longTerm=queries.flatMap(q=>o.archive.search(q).slice(0,2).map(row=>({title:row.title,excerpt:row.excerpt})));
      context.reminderPreferences=o.store.settings.get('inspiration/preferences/'+bot)??[];
    }
    if((bot==='cro'||bot==='advisor')&&holdings?.asOf&&holdings.positions.length){
      facts.push(fact('工作台登记的持仓快照：'+JSON.stringify(holdings),holdings.asOf,'portfolio:'+holdings.asOf));
    }
    if(bot==='cio'||bot==='advisor')selected.push(...[...new Map(discover.map(p=>[p.code,p])).values()].filter(p=>!selected.some(s=>s.code===p.code)).slice(0,3));
    await Promise.all(selected.map(async sec=>{
      try{
        if(bot==='mmo'){
          const res=await once('bars:'+sec.code,()=>callGateway<{bars:Bar[];bar_time_basis?:string}>({baseUrl:o.gateway},'market_bars',{code:sec.code,interval:'5m',limit:30,adjust:'none'}));
          if(res.stale||!['end','start'].includes(res.data.bar_time_basis??''))return;
          const shift=res.data.bar_time_basis==='start'?300000:0;
          const bars=res.data.bars.map(b=>({...b,stamp:Date.parse(time(b.time))+shift})).filter(b=>b.stamp<=+now&&b.volume_shares&&b.close>0&&b.high>=b.close&&b.low<=b.close).sort((a,b)=>a.stamp-b.stamp);
          const last=bars.at(-1),prev=bars.slice(-7,-1);
          if(!last||prev.length<6||+now-last.stamp>18*3600000||last.stamp-prev.at(-1)!.stamp!==300000)return;
          const hi=Math.max(...prev.map(b=>b.high)),lo=Math.min(...prev.map(b=>b.low));

          const stamp=new Date(last.stamp).toISOString();
          facts.push(fact(sec.name+' '+sec.code+'，北京时间'+new Date(last.stamp+28800000).toISOString().slice(0,16)+'的5分钟收线价'+last.close+'元，前六根最高'+hi+'、最低'+lo+'元。最近最多12根已收线数据（时刻UTC、开高低收、成交股数）'+JSON.stringify(bars.slice(-12).map(b=>[new Date(b.stamp).toISOString().slice(11,16),b.open,b.high,b.low,b.close,b.volume_shares])),stamp,'bar:'+sec.code+':'+stamp,undefined,sec.code+':区间边界'));
        }else{
          const res=await once('ann:'+sec.code,()=>callGateway<{announcements:unknown[]}>({baseUrl:o.gateway},'company_announcements',
            {code:sec.code,start:beijingDay(new Date(+now-2*86400000)),end:beijingDay(now),limit:3}));
          if(res.stale)return;
          let readBody=false;
          for(const a of rows(res.data.announcements)){
            if(!a.url||!a.title)continue;
            let excerpt='';
            if(!readBody&&typeof a.url==='string'&&/^https?:\/\//i.test(a.url)){
              readBody=true;
              const src=await once('disclosure:'+a.url,()=>callGateway<{text:string}>({baseUrl:o.gateway},'company_announcements',{url:a.url,start_page:1,end_page:2,max_chars:2600})).catch(()=>null);
              if(src&&!src.stale&&typeof src.data.text==='string')excerpt='；原文节选：'+src.data.text.trim().slice(0,1000);
            }
            facts.push(fact(sec.name+' '+sec.code+' 公告标题：'+a.title+excerpt,a.date,'ann:'+a.url,a.url));
          }
        }
      }catch{/* A failed public source provides no candidate evidence. */}
    }));
    return {context,facts:[...new Map(facts.map(f=>[f.id,f])).values()]};
  };
}
