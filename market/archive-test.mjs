import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'
import {installArchive} from './archive-store.mjs'
import {archivedSignals} from './eligibility.mjs'
const date='2026-12-11',keys=['a'.repeat(64),'b'.repeat(64)]
const row=key=>({key,date,target:null,board:key,codes:[],observations:{}})
const pack=rows=>gzipSync(JSON.stringify(Object.fromEntries(rows.map(r=>[r.key,r]))))
test('部分索引只供已验证策略读取，补齐必须保留已有结果',t=>{
 const dir=mkdtempSync(join(tmpdir(),'signals-'))
 t.after(()=>rmSync(dir,{recursive:true}))
 const partial=pack([row(keys[0])])
 assert.throws(()=>installArchive(dir,date,partial,keys))
 installArchive(dir,date,partial,keys,true)
 assert.equal(archivedSignals(dir)(keys[1],date),undefined)
 assert.deepEqual(archivedSignals(dir)(keys[0],date),row(keys[0]))
 const modified=pack([{...row(keys[0]),codes:['600001.SH']},row(keys[1])])
 assert.throws(()=>installArchive(dir,date,modified,keys),/补档/)
 const full=pack(keys.map(row))
 const receipt=installArchive(dir,date,full,keys)
 assert.equal(installArchive(dir,date,full,keys),receipt)
 assert.deepEqual(archivedSignals(dir)(keys[1],date),row(keys[1]))
 assert.throws(()=>installArchive(dir,date,modified,keys),/冲突/)
})
test('索引日期、压缩损坏、越界配置及旧记录冲突不得写入',t=>{
 const dir=mkdtempSync(join(tmpdir(),'signals-'))
 t.after(()=>rmSync(dir,{recursive:true}))
 const full=pack(keys.map(row))
 assert.throws(()=>installArchive(dir,'2026-12-12',full,keys))
 assert.throws(()=>installArchive(dir,date,full.subarray(0,20),keys))
 assert.throws(()=>installArchive(dir,date,full,[keys[0]]))
 writeFileSync(join(dir,date+'.json'),JSON.stringify({[keys[0]]:{date}}))
 assert.throws(()=>installArchive(dir,date,full,keys),/既有/)
})
test('部分补档保留原始字节，拒绝缩减和篡改，完整后拒绝旧请求',async t=>{
 const {readFileSync}=await import('node:fs')
 const dir=mkdtempSync(join(tmpdir(),'increment-'))
 t.after(()=>rmSync(dir,{recursive:true}))
 const all=[...keys,'c'.repeat(64)]
 const one=pack([row(keys[0])]),two=pack(keys.map(row))
 const put=data=>installArchive(dir,date,data,all,true)
 const before=put(one)
 assert.equal(put(two),put(two))
 assert.deepEqual(readFileSync(join(dir,date+'.partial.json.gz.'+before)),one)
 assert.throws(()=>put(one),/补档/)
 assert.throws(()=>put(pack([row(keys[0]),{...row(keys[1]),codes:['600001.SH']}])),/补档/)
 assert.deepEqual(archivedSignals(dir)(keys[1],date),row(keys[1]))
 installArchive(dir,date,pack(all.map(row)),all)
 assert.throws(()=>put(two),/降级/)
 assert.deepEqual(archivedSignals(dir)(all[2],date),row(all[2]))
})
test('盘前索引独立归档，禁止错日、沿用收盘数据和修改时点',t=>{
 const dir=mkdtempSync(join(tmpdir(),'opening-'))
 t.after(()=>rmSync(dir,{recursive:true}))
 const target='2026-12-14',cutoff=target+'T09:27:59+08:00'
 const close=pack(keys.map(row))
 installArchive(dir,date,close,keys)
 const make=extra=>pack(keys.map(key=>({...row(key),target,cutoff,...extra})))
 const put=data=>installArchive(dir,date,data,keys,false,target)
 assert.throws(()=>put(close))
 assert.throws(()=>put(make({target:'2026-12-15'})))
 assert.throws(()=>put(make({cutoff:target+'T09:30:00+08:00'})))
 assert.equal(put(make()),put(make()))
 const load=archivedSignals(dir)
 assert.equal(load(keys[0],date,target).target,target)
 assert.equal(load(keys[0],date).target,null)
})
import {mkdirSync} from 'node:fs'
import {versionedSignals} from './eligibility.mjs'
test('发行快照按策略键匹配，不覆盖开发档案，冲突拒绝',()=>{
 const root=mkdtempSync(join(tmpdir(),'signed-archive-'))
 try{
  const [a,b]=keys
  const save=(dir,id,codes=[])=>writeFileSync(join(dir,date+'.json.gz'),gzipSync(JSON.stringify({[id]:{...row(id),target:null,codes}})))
  save(root,a)
  const first=join(root,'signed-'+a),second=join(root,'signed-'+b)
  mkdirSync(first);mkdirSync(second)
  save(first,b,['600001.SH'])
  const load=versionedSignals(root)
  assert.deepEqual(load(a,date).codes,[])
  assert.deepEqual(load(b,date).codes,['600001.SH'])
  assert.equal(load('c'.repeat(64),date),undefined)
  assert.equal(archivedSignals(root)(b,date),undefined)
  save(second,b,['600002.SH'])
  assert.throws(()=>versionedSignals(root)(b,date),/冲突/)
 }finally{rmSync(root,{recursive:true,force:true})}
})
import {digest} from './repository.mjs'
test('签名目录限制策略范围，摘要不符时拒读',()=>{
 const root=mkdtempSync(join(tmpdir(),'signed-scope-'))
 try{
  const [a,b]=keys
  const dir=join(root,'signed-'+digest([a]))
  mkdirSync(dir)
  writeFileSync(join(dir,'catalog.json'),JSON.stringify({keys:[a]}))
  writeFileSync(join(dir,date+'.json.gz'),gzipSync(JSON.stringify({[a]:row(a),[b]:row(b)})))
  const load=versionedSignals(root)
  assert.equal(load(a,date).key,a)
  assert.equal(load(b,date),undefined)
  writeFileSync(join(dir,'catalog.json'),JSON.stringify({keys:[b]}))
  assert.throws(()=>versionedSignals(root),/摘要不符/)
 }finally{rmSync(root,{recursive:true,force:true})}
})
