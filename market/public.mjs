import {cohort} from './cohort.mjs'
import {changes,strategyHash} from './history.mjs'
import {titles} from './rank.mjs'
export async function browse(pool,url,officialOnly=false){
 const q=(url.searchParams.get('q')||'').trim().slice(0,80)
 const offset=Number(url.searchParams.get('offset')||0)
 if(!Number.isSafeInteger(offset)||offset<0)throw Error()
 const board=url.searchParams.get('board')||'year'
 if(!Object.hasOwn(titles,board))throw Error()
 const strategies=url.searchParams.getAll('strategy').slice(0,100)
 const favorites=url.searchParams.has('saved')?url.searchParams.get('saved').split(',').filter(Boolean):null
 if(favorites&&(favorites.length>200||favorites.some(id=>!/^[a-f0-9-]{36}$/.test(id))))throw Error('无效收藏')
 const fields=['nav','annual','ytd','mtd','drawdown']
 const bounds=fields.map(k=>url.searchParams.get(k)||null)
 const periods=['year','quarter','month','week','day','alpha']
 const minima=periods.map(k=>url.searchParams.get(k)||null)
 if([...bounds,...minima].some(v=>v!==null&&(!v.trim()||!Number.isFinite(Number(v)))))throw Error('无效业绩条件')
 const newcomer=url.searchParams.get('newcomer')==='1'
 // Narrow the ranking pass. Full scorecards and artwork are read only for the selected page.
 const needed=[board,'history','nav','shortQuarter',...periods.filter((_,i)=>minima[i]!==null),...fields.filter((_,i)=>bounds[i]!==null),...newcomer?['quarter','week']:[]]
 const {rows:page}=await pool.query(`
 with cutoff as (select max(day) as day from benchmark_archive), current as (
  select distinct on(bot_id) bot_id,id,summary,digest from releases where withdrawn_at is null
  ${officialOnly?"and summary->'source'->>'publisherId'='chives' and summary->>'pricingVersion'='free-v1' and summary->>'amount'='0'":""}
  order by bot_id,published_at desc,id desc
 ), popularity as materialized (
  select r.bot_id,count(distinct c.owner_id)::int as n from clones c join releases r on r.id=c.release_id
  join bots b on r.bot_id=b.id join users buyer on buyer.id=c.owner_id and not buyer.disabled where c.installed_at is not null and c.owner_id<>b.owner_id group by r.bot_id
 ), latest as materialized (
  select bot_id,jsonb_object_agg(board,score) metrics from rankings
  where as_of=(select day from cutoff) and board=any($12::text[]) group by bot_id
 ), candidates as materialized (
  select r.id,r.bot_id,r.digest,b.ledger_device is not null as authorized,nullif(u.nickname,'') nickname
  from current r join bots b on b.id=r.bot_id join users u on b.owner_id=u.id and not u.disabled
  left join versions v on v.bot_id=r.bot_id and v.digest=r.digest and ($1::text<>'' or cardinality($4::text[])>0)
  where ($10::uuid[] is null or r.bot_id=any($10::uuid[]))
   and (cardinality($4::text[])=0 or (case when v.payload->'strategy'->>'composite' is not null then ':composite'
     when v.payload->'strategy'->>'mechanical' is not null then ':mechanical'
     else coalesce(v.payload->'strategy'->>'executor',v.payload->'strategy'->>'id') end)=any($4))
   and ($1='' or strpos(lower(concat_ws(' ',nullif(u.nickname,''),b.slug||'@'||u.handle,r.summary->>'name',
   r.summary->>'summary',r.summary->'source'->>'id',r.summary->'source'->>'publisherId',
   v.payload->'strategy'->>'title')),lower($1))>0)
 ), results as (
  select c.*,coalesce(p.n,0) clones,
  (not (latest.metrics ? 'quarter') or latest.metrics ? 'shortQuarter') as is_new,
  case when latest.metrics ? 'nav' then
   (select jsonb_object_agg(k,(latest.metrics->>'nav')::numeric-1)
    from unnest(array['year','quarter','month','week','day']) as t(k)) || latest.metrics
   else latest.metrics end metrics from candidates c
  left join popularity p using(bot_id) left join latest on latest.bot_id=c.bot_id and c.authorized
 ), selected as materialized (
 select *,count(*) over()::int total,
 bit_xor(hashtextextended(concat_ws('|',id,clones,authorized,metrics::text),0)) over()::text as generation,
 count(*) filter(where $3='clones' or metrics ? $3) over()::int eligible
 from results where true
 and (not $11::boolean or (is_new and (metrics->>'week')::numeric>0))
 and ($5::numeric is null or (metrics->>'nav')::numeric>=$5)
 and ($6::numeric is null or (metrics->>'annual')::numeric>=$6/100)
 and ($7::numeric is null or (metrics->>'ytd')::numeric>=$7/100)
 and ($8::numeric is null or (metrics->>'mtd')::numeric>=$8/100)
 and ($9::numeric is null or (metrics->>'drawdown')::numeric<=$9/100)
 and ($13::numeric is null or (metrics->>'year')::numeric>=$13/100)
 and ($14::numeric is null or (metrics->>'quarter')::numeric>=$14/100)
 and ($15::numeric is null or (metrics->>'month')::numeric>=$15/100)
 and ($16::numeric is null or (metrics->>'week')::numeric>=$16/100)
 and ($17::numeric is null or (metrics->>'day')::numeric>=$17/100)
 and ($18::numeric is null or (metrics->>'alpha')::numeric>=$18/100)
 order by (case when $3='clones' then clones else (metrics->>$3)::numeric end) * (case when $3='defense' then -1 else 1 end) desc nulls last,
 case when $3<>'clones' and (metrics->>$3) is null then (metrics->>'history')::numeric end desc nulls last,
 clones desc,bot_id limit 100 offset $2
 )
 select cutoff.day::text as as_of,s.generation,r.summary,s.bot_id,s.nickname,s.clones,s.total,s.eligible,
 v.payload->>'portrait' portrait,v.payload->'strategy'->>'title' title,
 v.payload->'strategy'->>'cadence' cadence,v.payload->'strategy'->>'id' strategy,
 case when v.payload->'strategy'->>'composite' is not null then ':composite'
     when v.payload->'strategy'->>'mechanical' is not null then ':mechanical'
     else coalesce(v.payload->'strategy'->>'executor',v.payload->'strategy'->>'id') end family,
 case when s.authorized then s.metrics || full_scores.metrics end metrics
 from cutoff left join selected s on true left join releases r on r.id=s.id
 left join versions v on v.bot_id=s.bot_id and v.digest=s.digest
 left join lateral (select jsonb_object_agg(board,score) metrics from rankings
   where bot_id=s.bot_id and as_of=cutoff.day and s.authorized) full_scores on true
 order by (case when $3='clones' then s.clones else (s.metrics->>$3)::numeric end) *
 (case when $3='defense' then -1 else 1 end) desc nulls last,
 case when $3<>'clones' and (s.metrics->>$3) is null then (s.metrics->>'history')::numeric end desc nulls last,
 s.clones desc,s.bot_id`,
 [q,offset,board,strategies,...bounds,favorites,newcomer,needed,...minima])
 const rows=page.filter(x=>x.bot_id)
 return {generation:page[0]?.generation??null,asOf:page[0]?.as_of??null,titles,total:rows[0]?.total??0,eligible:rows[0]?.eligible??0,rows:rows.map(({summary,total,eligible,as_of,generation,...extra})=>({...summary,...extra}))}
}
export async function detail(pool,id){
 const {rows:[record]}=await pool.query(`select r.bot_id,r.digest,r.version,v.payload->>'guide' guide from releases r join versions v using(bot_id,digest)
 join bots owner_bot on owner_bot.id=r.bot_id join users publisher on publisher.id=owner_bot.owner_id
 where r.id=$1 and withdrawn_at is null and not publisher.disabled`,[id])
 if(!record)throw Error()
 const arg=[record.bot_id]
 const versions=await pool.query(`select r.version,r.published_at,v.payload->'strategy' strategy
  from releases r join versions v using(bot_id,digest)
  where r.bot_id=$1 and r.withdrawn_at is null order by r.published_at,r.id`,arg)
 const studies=await pool.query(`select result from optimizations o join bots b on b.id=o.bot_id
  where o.bot_id=$1 and b.ledger_device is not null order by result->>'effectiveDay' desc,proposal_id`,arg)
 const history=versions.rows.map(({strategy,version,published_at},i)=>{
  const hash=strategyHash(strategy)
  const study=studies.rows.find(({result})=>result.strategy===hash&&result.effectiveDay<=new Date(+published_at+28800000).toISOString().slice(0,10))?.result
  return {version,published_at,executor:strategy.executor??strategy.id,changes:changes(versions.rows[i-1]?.strategy,strategy),study}
 }).reverse()
 const days=await pool.query(`select day::text,coalesce(evidence->>'verifiedRelease'=$2,false) as "inRelease", coalesce(evidence->'verifiedNav',evidence->'nav') nav,coalesce(evidence->'verifiedBenchmark',evidence->'benchmark',
 (select to_jsonb(q.close) from benchmark_archive q where q.day=settlements.day)) benchmark,evidence->'positions' positions,
 evidence->'cash' cash,evidence->'assets' assets,evidence->'due' due,
 case when jsonb_typeof(evidence->'actions')='array' then
  (select coalesce(jsonb_agg(jsonb_build_object('stage',a->'stage','code',a->'code','amount',a->'amount','shares',a->'shares') order by n),'[]'::jsonb)
   from jsonb_array_elements(evidence->'actions') with ordinality as events(a,n)) end actions,
 evidence->'trades' trades,evidence->'rebalance' rebalance from settlements join accounts on accounts.id=account_id
 where bot_id=$1 and ((verified and evidence->>'prelaunch' is distinct from 'true') or
 (accounts.sample_grant is null and exists(select 1 from rankings h join bots b on b.id=h.bot_id
  join users u on u.id=b.owner_id where h.bot_id=$1 and h.as_of=settlements.day and h.board='officialLedger'
  and u.handle='chives' and not u.disabled and b.ledger_binding is not null))) and exists(select 1 from bots where id=$1 and ledger_device is not null) order by day`,[record.bot_id,record.digest])
 if(days.rows.length){
  const first=days.rows[0]
  const {rows:[prior]}=await pool.query(`select close::float8 as value from benchmark_archive
   where day<$1::date and day>=$1::date-16
   and exists(select 1 from benchmark_archive where day=$1::date and close=$2::numeric)
   order by day desc limit 1`,[first.day,first.benchmark])
  first.previousBenchmark=prior?.value??null
 }
 // Old settlements can predate ingestion redaction. Never publish skipped picks.
 for(const day of days.rows){
  day.trades=(Array.isArray(day.trades)?day.trades:[])
   .filter(t=>Number.isSafeInteger(t?.shares)&&t.shares>0)
   .map(({code,side,shares,price,fee,at,ruleVersion})=>({code,side,shares,price,fee,at,status:'成交',...(ruleVersion?{ruleVersion}:{})}))
 }
 const usage=await pool.query(`select summary from usage_reports join bots b on b.id=bot_id
  where b.id=$1 and b.share_usage and b.ledger_device is not null
  and through_day>=(now() at time zone 'Asia/Shanghai')::date-30`,arg)
 return {cohort:await cohort(pool,id),release:record.version,guide:record.guide,versions:history,days:days.rows,usage:usage.rows[0]?.summary??null}
}
