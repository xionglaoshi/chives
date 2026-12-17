import {supportedIssuer} from './opening-books.mjs'
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {z} from 'zod'
import {normalizeDistribution,implementation,isCorrection,compact} from './distribution-notice.mjs'

async function download(url,options={}){
 const r=await fetch(url,{...options,headers:{Referer:'https://www.cninfo.com.cn/'},redirect:'error',signal:AbortSignal.timeout(15000)})
 if(!r.ok)throw Error('公告源不可用')
 const chunks=[]
 let size=0
 for await(const part of r.body){
  size+=part.length
  if(size>12582912)throw Error('公告过大')
  chunks.push(part)
 }
 return Buffer.concat(chunks)
}
function extract(bytes){
 if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('公告格式不符')
 const home='/opt/chives-hub/pdf-tools/usr'
 return new Promise((resolve,reject)=>{
  const child=execFile(home+'/bin/pdftotext',['-layout','-enc','UTF-8','-','-'],
   {timeout:10000,maxBuffer:512000,env:{LD_LIBRARY_PATH:home+'/lib/x86_64-linux-gnu'}},
   (e,text)=>e?reject(Error('公告原文无法完整提取')):resolve(text))
  child.stdin.on('error',reject)
  child.stdin.end(bytes)
 })
}
let directory
async function institutions(load){
 const data=JSON.parse((await load('https://www.cninfo.com.cn/new/data/szse_stock.json')).toString())
 return data.stockList
}
export async function readNotice(row,through,load=download,parse=extract){
 const {code,record,ex,notice}=row
 if(!/^\d{6}\.(SH|SZ|BJ)$/.test(code))throw Error('证券代码不符')
 const begin=new Date(Date.parse(z.iso.date().parse(notice))-3*86400000).toISOString().slice(0,10)
 const end=z.iso.date().parse(through)
 const issuers=await (load===download?(directory??=institutions(load)):institutions(load))
 const matches=issuers.filter(x=>x.code===code.slice(0,6)&&supportedIssuer(x)&&(x.category!=='CDR'||code.endsWith('.SH')))
 if(matches.length!==1||!/^\w+$/.test(matches[0].orgId))throw Error('机构代码缺失或歧义')
 const org=matches[0].orgId
 const found=new Map()
 for(const term of ['权益分派','分红派息','利润分配实施']){
  const body=new URLSearchParams({pageNum:'1',pageSize:'30',column:'szse',tabName:'fulltext',stock:code.slice(0,6)+','+org,searchkey:term,seDate:begin+'~'+end,isHLtitle:'false'})
  const result=JSON.parse((await load('https://www.cninfo.com.cn/new/hisAnnouncement/query',{method:'POST',body})).toString())
  if(!Number.isSafeInteger(result.totalAnnouncement)||result.totalAnnouncement!==(result.announcements??[]).length)throw Error('实施公告索引不完整')
  for(const item of result.announcements??[]){
   if(item.secCode!==code.slice(0,6)||item.orgId!==org)throw Error('公告机构不符')
   const title=compact(item.announcementTitle)
   if(isCorrection(title))throw Error('存在权益更正公告，待复核')
   if(!implementation.test(title))continue
   const path=/^finalpage\/(\d{4}-\d{2}-\d{2})\/(\d+)\.PDF$/.exec(item.adjunctUrl)
   if(!path)throw Error('公告来源异常')
   if(path[1]>record||path[1]<begin)continue
   const url='https://static.cninfo.com.cn/'+item.adjunctUrl
   found.set(url,{title,date:path[1],url})
  }
 }
 if(found.size!==1)throw Error('实施公告缺失或不唯一')
 const [filing]=found.values()
 const bytes=await load(filing.url),text=await parse(bytes)
 const revision=createHash('sha256').update(bytes).digest('hex')
 const {action,pending}=normalizeDistribution(code,filing,{text,content_sha256:revision,url:filing.url,truncated:false},new Date())
 if(!action)throw Error(pending)
 if(action.recordDate!==record||action.exDate!==ex||Math.abs(action.cashPerShare-row.cash)>1e-8||
    Math.abs((action.stockPerShare??0)-row.stock)>1e-8)throw Error('公告与实施分配表不一致')
 return {action,bytes}
}

export async function archiveNotice(pool,row,through){
 const {action,bytes}=await readNotice(row,through)
 const result=await pool.query(`insert into distribution_notices(action_id,revision,terms,document)
  values($1,$2,$3,$4) on conflict(action_id,revision) do nothing`,[action.id,action.revision,action,bytes])
 if(!result.rowCount){
  const {rows:[saved]}=await pool.query('select document from distribution_notices where action_id=$1 and revision=$2',[action.id,action.revision])
  if(!saved?.document.equals(bytes))throw Error('公告归档原文不一致')
 }
 return action
}
