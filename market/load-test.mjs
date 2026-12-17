// Disposable database only. Uses generated publications, not real owners or accounts.
import pg from 'pg'
import {userInfo} from 'node:os'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {browse} from './public.mjs'
import {titles} from './rank.mjs'
const user='chives-hub-stage',host='/var/lib/'+user
assert.equal(userInfo().username,user)
const database='load_'+randomUUID().replaceAll('-','')
const admin=new pg.Client({host,user,database:'postgres'})
await admin.connect()
await admin.query('create database '+database)
const pool=new pg.Pool({host,user,database,max:4,statement_timeout:60000})
try{
 await pool.query(readFileSync('../schema.sql','utf8'))
 await pool.query(`
 insert into benchmark_archive values(current_date,3000);
 insert into users(subject,handle) select 'subject'||i,'user'||i from generate_series(1,100)i;
 insert into devices(owner_id) select id from users;
 insert into bots(owner_id,slug,ledger_device)
 select d.owner_id,'bot_'||i,d.id from devices d cross join generate_series(1,100)i;
 insert into versions(bot_id,digest,payload)
 select id,repeat('a',64),jsonb_build_object('portrait',repeat('portrait',500),
 'strategy',jsonb_build_object('id',case when slug='bot_42' then 'ma' else 'spring' end,'title','均线回升','cadence','daily')) from bots;
 insert into releases(bot_id,digest,version,summary,signature)
 select id,repeat('a',64),'1.0.0',jsonb_build_object('name',slug,'summary',repeat('量价观察',18)),'test' from bots;
 insert into clones select gen_random_uuid(),u.id,r.id,now() from releases r join bots b on b.id=r.bot_id
 join users u on u.id<>b.owner_id and u.handle in ('user1','user2','user3');
 insert into rankings(board,as_of,bot_id,score,clones)
 select board,current_date,id,substring(slug from 5)::int/100.0,0 from bots
 cross join unnest(array['year','quarter','week','nav','ytd','annual','mtd','drawdown','defense','history','day','month'])board;
 analyze;`)
 const read=q=>browse(pool,new URL('http://test/?'+q))
 const cases=['','offset=9900','q=bot_42@user77','strategy=ma','annual=50&drawdown=0.75e2',
  'board=defense','board=clones','q='+encodeURIComponent('均线')]
 const baseline=process.argv.includes('--compare')?(await import('./baseline-public.mjs')).browse:null
 const old=baseline&&(async(...args)=>{const result=await baseline(...args);return {...result,rows:result.rows.map(r=>({...r,family:r.strategy}))}})
 for(const q of cases){
  const start=performance.now()
  const page=await read(q)
  console.log(q||'year',page.total,page.eligible,Math.round(performance.now()-start)+'ms')
  if(old)assert.deepEqual(page,await old(pool,new URL('http://test/?'+q)))
  if(!q)assert.equal(page.total,10000)
  if(q.startsWith('strategy'))assert.equal(page.total,100)
  if(q.startsWith('annual'))assert.equal(page.total,2600)
  if(q.startsWith('q=bot'))assert.equal(page.total,1)
 }
 const start=performance.now()
 const pages=await Promise.all(['','offset=100','offset=200','offset=300'].map(read))
 assert.equal(new Set(pages.flatMap(p=>p.rows.map(r=>r.bot_id))).size,400)
 console.log('4 concurrent pages',Math.round(performance.now()-start)+'ms')
 if(process.argv.includes('--walk')){
  const expected=(await pool.query(`select b.id from bots b join users u on u.id=b.owner_id
   order by substring(b.slug from 5)::int desc,
    (case when u.handle in ('user1','user2','user3') then 2 else 3 end) desc,b.id`)).rows
  const elapsed=[]
  for(let offset=0;offset<expected.length;offset+=100){
   const before=performance.now()
   const current=await read('offset='+offset)
   elapsed.push(performance.now()-before)
   assert.equal(current.eligible,10000)
   assert.equal(current.generation,pages[0].generation)
   assert.deepEqual(current.rows.map(r=>r.bot_id),expected.slice(offset,offset+100).map(r=>r.id))
  }
  elapsed.sort((a,b)=>a-b)
  console.log('100 pages verified including ties. p50/p95/max ms',...[49,94,99].map(i=>Math.round(elapsed[i])))
  for(const board of Object.keys(titles)){
   const url='board='+board
   const first=await read(url)
   assert.equal(first.total,10000)
   if(old)assert.deepEqual(first,await old(pool,new URL('http://test/?'+url)))
  }
  console.log('verified boards',Object.keys(titles).length)
 }
}finally{
 await pool.end()
 await admin.query('drop database '+database)
 await admin.end()
}
