// Public transport has no login, write handlers, device tokens or signing operations.
import {createServer} from 'node:http'
import pg from 'pg'
import {browse,detail} from './public.mjs'
import {archive} from './repository.mjs'
const pool=new pg.Pool({host:'/var/lib/chives-hub-stage',user:'chives-hub-stage',database:'postgres',
 max:3,connectionTimeoutMillis:3000,options:'-c default_transaction_read_only=on -c statement_timeout=4000'})
const rates=new Map(), cache=new Map()
setInterval(()=>rates.clear(),60000).unref()
const server=createServer(async(req,res)=>{
 const send=(code,out,zip=false)=>{
  res.writeHead(code,{'content-type':zip?'application/zip':'application/json; charset=utf-8',
   'cache-control':code===200?'public, max-age=30':'no-store','x-content-type-options':'nosniff'})
  res.end(zip?out:JSON.stringify(out))
 }
 try{
  if(req.method!=='GET'||req.headers['transfer-encoding']||Number(req.headers['content-length']))return send(405,{})
  if(req.url.length>10000)return send(414,{})
  const ip=req.headers['x-market-ip']||req.socket.remoteAddress
  if(rates.size>30000&&!rates.has(ip))return send(429,{})
  rates.set(ip,(rates.get(ip)||0)+1)
  if(rates.get(ip)>180||pool.waitingCount>20)return send(429,{})
  const url=new URL(req.url,'http://localhost'), p=url.searchParams
  const path=url.pathname
  if(path==='/browse'){
   const hit=cache.get(req.url)
   if(hit&&hit.until>Date.now())return send(200,hit.list)
   const list=await browse(pool,url,true)
   if(cache.size>=64)cache.delete(cache.keys().next().value)
   cache.set(req.url,{until:Date.now()+30000,list})
   return send(200,list)
  }
  if(!['/resolve','/detail','/release','/zip'].includes(path))return send(404,{})
  const resolve=path==='/resolve'
  const {rows}=await pool.query(`select r.id,r.summary,r.signature,v.payload from releases r
   join versions v using(bot_id,digest) join bots b on b.id=r.bot_id join users u on u.id=b.owner_id
   where r.withdrawn_at is null and u.handle='chives' and not u.disabled and r.summary->>'pricingVersion'='free-v1'
   and r.summary->>'amount'='0' and `+(resolve?'b.slug=$1 and u.handle=$2 and r.version=$3':'r.id=$1'),
   resolve?['slug','owner','version'].map(k=>p.get(k)):[p.get('id')])
  if(rows.length!==1)return send(404,{})
  const {id,summary,signature,payload}=rows[0]
  if(resolve)return send(200,{id})
  if(path==='/detail')return send(200,await detail(pool,id))
  const {workId,releaseId,source,origin}=summary
  const release={workId,releaseId,source,origin,signature,package:payload}
  if(path==='/zip')return send(200,archive({release}),true)
  send(200,release)
 }catch(e){if(e.code)console.warn('public read',e.code);send(400,{})}
})
server.maxConnections=100
server.listen(18650,'127.0.0.1')
