// Live reference records, synthetic 100-share holdings. No user tables are read.
import {archiveNotice} from './notices.mjs'
import pg from 'pg'
import {distributionHistory,checkDistributions,noticeEvents} from './distributions.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {userInfo} from 'node:os'
assert.equal(userInfo().username,'chives-hub-stage')
const pool=new pg.Pool({host:'/var/lib/chives-hub-stage',database:'postgres'})
try{
 const data=await distributionHistory(pool,'2026-08-01','2026-12-16')
 for(const id of ['000001.SZ@2026-09-24','301237.SZ@2026-09-01']){
  const {ex,record,code,cash}=data.flatMap(s=>s.records).find(x=>x.id===id)
  const actions=cash?['confirmed','paid'].map(stage=>({id,code,shares:100,amount:2490,stage})):[{id,code,shares:40,amount:0,stage:'shares-credited'}]
  const days=[{date:record,positions:[{code,shares:100}],actions:[]},{date:ex,positions:[],actions}]
  const checked=await noticeEvents(days,checkDistributions(days,data),x=>archiveNotice(pool,x,'2026-12-16'))
  assert.deepEqual(checked[1],actions)
  const {rows:[saved]}=await pool.query('select terms,document,revision from distribution_notices where action_id=$1 order by observed_at desc',[id])
  assert.equal(createHash('sha256').update(saved.document).digest('hex'),saved.revision)
  console.log(id,saved.terms.paymentDate,saved.terms.listingDate,saved.terms.source,saved.document.length,'PASS')
 }
}finally{await pool.end()}
