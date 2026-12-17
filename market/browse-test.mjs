import {closeAccount} from './closure.mjs'
import {profile} from './profile.mjs'
import {manage} from './account-admin.mjs'
import {repository} from './repository.mjs'
import {browse,detail} from './public.mjs'
import pg from 'pg'
import {userInfo} from 'node:os'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const user='chives-hub-stage'
assert.equal(userInfo().username,user)
const host='/var/lib/'+user
const admin=new pg.Client({host,user,database:'postgres'})
const database='browse_'+randomUUID().replaceAll('-','')
await admin.connect()
await admin.query('create database '+database)
const pool=new pg.Pool({host,user,database,max:1})
try{
 await pool.query(readFileSync('../schema.sql','utf8'))
 await pool.query(`
 insert into users(subject,handle) values('user','user'),('fan','fan');
 insert into bots(owner_id,slug) select id,'bot_'||n from users cross join generate_series(1,253)n where handle='user';
 insert into devices(owner_id) select id from users where handle='user';
 update bots set ledger_device=(select id from devices);
 insert into versions(bot_id,digest,payload) select id,repeat('a',64),'{"strategy":{"id":"test"}}' from bots;
 insert into releases(bot_id,digest,version,summary,signature)
 select id,repeat('a',64),'1.0.0',jsonb_build_object('name',slug),'test' from bots;
 insert into clones select gen_random_uuid(),u.id,r.id,now() from users u cross join releases r
 where u.handle='fan' and r.summary->>'name'='bot_252';
 insert into rankings(board,as_of,bot_id,score,clones)
 select board,current_date,id,substring(slug from 5)::int,0 from bots cross join (values('year'),('defense')) t(board)
 where slug not in ('bot_252','bot_253');
 update rankings set score=250 where board='year' and score=251;
 `)
 const page=query=>browse(pool,new URL('http://test/?'+query))
 assert.equal((await page('')).eligible,0)
 assert.equal((await page('')).asOf,null)
 await pool.query('insert into benchmark_archive(day,close) values(current_date,3200)')
 const a=await page(''),b=await page('offset=100'),c=await page('offset=200')
 assert.equal(typeof a.generation,'string')
 assert.equal(a.generation,b.generation)
 assert.equal(a.generation,c.generation)
 assert(!('generation' in a.rows[0]))
 const cloned=await pool.query(`insert into clones select gen_random_uuid(),u.id,r.id,now()
 from users u cross join releases r where u.handle='fan' and r.summary->>'name'='bot_149' returning request_id`)
 const changed=await page('offset=100')
 assert.equal(a.asOf,changed.asOf)
 assert.notEqual(a.generation,changed.generation)
 await pool.query('delete from clones where request_id=$1',[cloned.rows[0].request_id])
 assert.equal(a.generation,(await page('')).generation)
 console.log('PASS stable page generation and same-day clone changes')
 assert.deepEqual([a.total,a.eligible,a.rows.length,b.rows.length,c.rows.length],[253,251,100,100,53])
 const rows=[...a.rows,...b.rows,...c.rows]
 assert.equal(new Set(rows.map(x=>x.bot_id)).size,253)
 assert.equal(rows[250].name,'bot_1')
 assert.equal((await page('board=defense')).rows[0].name,'bot_1')
 const fans=await page('board=clones')
 assert.equal(fans.rows[0].name,'bot_252')
 assert.equal(fans.eligible,253)
 assert.equal((await page('saved='+rows[250].bot_id)).rows[0].name,'bot_1')
 assert.equal((await page('saved=')).total,0)
 assert.equal((await page('q=bot_1@user')).total,1)
 assert.equal((await page('strategy=other')).total,0)
 await pool.query(`update versions set payload=jsonb_build_object('strategy',jsonb_build_object('id',slug,'executor','ma') ||
 case slug when 'bot_2' then '{"composite":{}}'::jsonb when 'bot_3' then '{"mechanical":{}}'::jsonb else '{}'::jsonb end)
 from bots where bots.id=versions.bot_id and slug in ('bot_1','bot_2','bot_3')`)
 for(const [key,name] of [['ma','bot_1'],[':composite','bot_2'],[':mechanical','bot_3']]){
  const result=await page('strategy='+key)
  assert.equal(result.total,1)
  assert.equal(result.rows[0].name,name)
  assert.equal(result.rows[0].family,key)
 }
 assert.equal((await page('board=clones&year=25000')).total,2)
 await assert.rejects(page('day=NaN'))
 await pool.query(`insert into rankings select 'week',current_date,id,0.03,0 from bots where slug in ('bot_1','bot_2');
 insert into rankings select 'quarter',current_date,id,0.02,0 from bots where slug='bot_2'`)
 assert.equal((await page('board=clones&quarter=2&week=3')).total,1)
 assert.equal((await page('quarter=2&week=3.01')).total,0)
 assert.equal((await page('alpha=0')).total,0)
 const fresh=await page('board=week&newcomer=1')
 assert.deepEqual(fresh.rows.map(r=>r.name),['bot_1'])
 const {rows:[release]}=await pool.query("select id,bot_id from releases where summary->>'name'='bot_1'")
 await pool.query('insert into accounts(bot_id) values($1)',[release.bot_id])
 await pool.query(`insert into settlements(account_id,day,digest,evidence,verified)
 select id,current_date,'synthetic','{"nav":1.2,"positions":[],"trades":[]}',true from accounts`)
 assert.equal((await detail(pool,release.id)).days[0].previousBenchmark,null)
 await pool.query(`insert into benchmark_archive(day,close) values(current_date-3,3000),(current_date-1,3100);
 update settlements set evidence=evidence||'{"verifiedBenchmark":3200}'::jsonb`)
 assert.equal((await detail(pool,release.id)).days[0].previousBenchmark,3100)
 assert.equal((await detail(pool,release.id)).days[0].actions,null)
 await pool.query(`update settlements set evidence=evidence||'{"actions":[{"id":"private","code":"600001.SH","stage":"paid","amount":1250,"shares":0}]}'::jsonb`)
 assert.deepEqual((await detail(pool,release.id)).days[0].actions,[{code:'600001.SH',stage:'paid',amount:1250,shares:0}])
 const fill={code:'600001.SH',side:'买入',shares:100,price:10,fee:500,at:'09:30'}
 await pool.query("update settlements set evidence=jsonb_set(evidence,'{trades}',$1::jsonb)",
  [JSON.stringify([{shares:0,code:'private'},{...fill,status:'internal',notes:'private'},null])])
 assert.deepEqual((await detail(pool,release.id)).days[0].trades,[{...fill,status:'成交'}])
 console.log('PASS legacy skipped picks and internal fill metadata excluded')
 console.log('PASS payout detail, missing history remains null and internal ID excluded')
 await pool.query('update benchmark_archive set close=3300 where day=current_date')
 assert.equal((await detail(pool,release.id)).days[0].previousBenchmark,null)
 await pool.query('insert into benchmark_archive(day,close) values(current_date+1,3300)')
 const next=await page('')
 assert.notEqual(next.asOf,a.asOf)
 assert.equal(next.eligible,0)
 assert.equal(next.total,253)
 assert.equal((await page('board=clones')).eligible,253)
 assert.equal((await page('annual=0')).asOf,next.asOf)
 assert.equal((await page('year=0')).total,0)
 assert.equal(next.rows[0].metrics,null)
 await pool.query('delete from benchmark_archive where day=current_date+1')
 assert.equal((await page('')).eligible,251)
 console.log('PASS stale scores excluded when benchmark advances, clone board and empty filters retained')
 console.log('PASS inception benchmark previous session, missing and conflicting archive')
 await pool.query('begin')
 try{
  await pool.query(`update bots set ledger_binding=repeat('a',64),share_usage=true,usage_grant=gen_random_uuid() where slug='bot_1';
   insert into usage_reports select id,current_date,'{}' from bots where slug='bot_1';
   with other as (insert into devices(owner_id) select owner_id from bots where slug='bot_2' returning id)
   update bots set ledger_device=other.id from other where slug='bot_2'`)
  await pool.query("update devices set revoked_at=now() where id=(select ledger_device from bots where slug='bot_1')")
  assert.equal((await page('q=bot_1@user')).rows[0].metrics,null)
  assert.equal((await detail(pool,release.id)).days.length,0)
  assert.equal((await pool.query('select * from usage_reports')).rowCount,0)
  assert.equal((await pool.query("select 1 from bots where slug='bot_1' and ledger_device is null and not share_usage and usage_grant is null and ledger_binding=repeat('a',64)")).rowCount,1)
  assert.equal((await page('q=bot_2@user')).eligible,1)
 }finally{await pool.query('rollback')}
 console.log('PASS device revocation hides ledger and usage, retains binding and unrelated device')
 await pool.query("update bots set ledger_device=null where slug='bot_1'")
 assert.equal((await page('q=bot_1@user')).rows[0].metrics,null)
 assert.equal((await page('board=week&newcomer=1')).total,0)
 assert.equal((await detail(pool,release.id)).days.length,0)
 const author=(await pool.query("select id from users where handle='user'")).rows[0]
 const before=await profile(pool,author)
 const change={owner:'user',revision:before.revision,nickname:'价值研究员'}
 for(const nickname of ['Ｃｈｉｖｅｓ','官 方','user@fake','昵称'.repeat(13)])
  await assert.rejects(profile(pool,author,{...change,nickname}))
 await assert.rejects(profile(pool,author,{...change,owner:'fan'}))
 await assert.rejects(profile(pool,author,{...change,official:true}))
 const updated=await profile(pool,author,change)
 assert.equal(updated.owner,before.owner)
 assert.equal((await page('q=价值研究员')).total,253)
 assert.equal((await page('q=bot_1@user')).rows[0].nickname,change.nickname)
 await assert.rejects(profile(pool,author,change))
 await profile(pool,author,{...change,revision:updated.revision,nickname:''})
 assert.equal((await page('q=价值研究员')).total,0)
 console.log('PASS stable owner, nickname search, stale edits, impersonation and clearing')
 const repo=repository(pool,null)
 const {rows:[fan]}=await pool.query("select id from users where handle='fan'")
 const request={offerId:release.id,requestId:randomUUID(),pricingVersion:'free-v1'}
 await pool.query(`update releases set summary=summary||'{"pricingVersion":"free-v1"}'::jsonb;
 insert into users(subject,handle,official) values('reserved','chives',true);
 update bots set auto_publish=true`)
 const access=(action,handle='user')=>manage(pool,{handle,action,reason:'isolated test'})
 await assert.rejects(access('suspend','chives'))
 await access('suspend')
 assert.equal((await access('suspend')).events.length,1)
 assert.equal((await page('')).total,0)
 assert.equal((await repo.list()).length,0)
 await assert.rejects(detail(pool,release.id))
 await assert.rejects(repo.acquire(fan.id,request),/发行已失效/)
 assert.equal((await access('resume')).disabled,false)
 assert.equal((await pool.query('select * from devices where revoked_at is null')).rowCount,0)
 assert.equal((await pool.query('select * from bots where auto_publish')).rowCount,0)
 assert.equal((await page('')).total,253)
 await repo.acquire(fan.id,request)
 const {id}=await access('freeze')
 const pkg={format:2,id:'sample',name:'test',release:'1.0.0',strategy:{botId:'sample',name:'test'}}
 const {hash}=await repo.put(id,pkg,null)
 await assert.rejects(repo.put(id,pkg,hash,true),/发行未获授权/)
 await access('unfreeze')
 assert((await repo.put(id,pkg,hash,true)).pending)
 assert.equal((await access('status')).events.length,4)
 const devices=(await pool.query("insert into devices(owner_id,expires_at) select $1,now()+interval '1 day' from generate_series(1,2) returning id",[id])).rows
 const client={id,device:devices[0].id}
 const preview=()=>closeAccount(pool,client,{action:'preview',owner:'user'})
 const close=(challenge,device=client.device,confirmation='注销 user')=>closeAccount(pool,{id,device},{action:'close',owner:'user',challenge,confirmation})
 const first=await preview()
 assert.equal(first.bots,254)
 assert.equal(first.days,1)
 await assert.rejects(close(first.challenge,devices[1].id))
 await assert.rejects(close(first.challenge,client.device,'注销 fan'))
 await pool.query("update devices set closure_until=now()-interval '1 minute' where id=$1",[client.device])
 await assert.rejects(close(first.challenge))
 const second=await preview()
 await pool.query("insert into bots(owner_id,slug) values($1,'newbot')",[id])
 await assert.rejects(close(second.challenge))
 assert.equal((await page('')).total,253)
 const finalScope=await preview()
 assert.deepEqual(await close(finalScope.challenge),{closed:true})
 await assert.rejects(close(finalScope.challenge))
 await assert.rejects(access('resume'))
 await assert.rejects(repo.acquire(fan.id,request))
 await assert.rejects(detail(pool,release.id))
 assert.equal((await page('')).total,0)
 for(const table of ['accounts','devices','rankings','settlements','release_reviews']){
  assert.equal((await pool.query('select * from '+table)).rowCount,0)
 }
 assert.equal((await pool.query("select * from versions where payload<>'{}'")).rowCount,0)
 assert.equal((await pool.query("select * from users where subject='user'")).rowCount,0)
 assert.equal((await pool.query("select * from clones where owner_id=$1",[fan.id])).rowCount,2)
 console.log('PASS self closure, device binding, expiry, changed scope, irreversible, other clone references preserved')
 console.log('PASS suspension, stale links, revoked devices, official isolation, publishing freeze and audit')
 console.log('PASS revoked consent hides scores and verified detail')
 console.log('PASS newcomer eligibility')
 console.log('PASS 253 works, 251 ranked, 3 pages, ties, missing scores, defense, popularity, favorites, full ID and strategy')
}finally{
 await pool.end()
 await admin.query('drop database '+database)
 await admin.end()
}
