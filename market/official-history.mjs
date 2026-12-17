import {digest as canonical} from './repository.mjs'
// Run only on the developer Mac. No writable account handles or device tokens.
import {DatabaseSync} from 'node:sqlite'
const db=new DatabaseSync(new URL('../public-data/mechanical-cache/marketdata/daily.sqlite',import.meta.url),{readOnly:true})
const quote=db.prepare('select high,low,close,volume from bars where code=? and date=?')
const bars={}
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {audit,project} from './ledger.mjs'
const read=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url)))
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const manifest=read('config/fund-strategies.json').map(({botId})=>{
 const {state,hash:digest}=read('bots/'+botId+'/fund/account.json')
 if(!state.id||hash(state)!==digest)throw Error('账户校验失败 '+botId)
 const days=state.days.map(project)
 const checked=audit(days)
 for(const d of checked)for(const {code} of [...d.positions,...d.trades.filter(t=>t.shares)]){
  const prices=bars[code]??={}
  prices[d.date]??=quote.get(code,d.date)
 }
 return {slug:botId,binding:hash(['chives',botId,state.id]),days:days.map((d,i)=>[d.date,hash(d),canonical(checked[i])])}
})
if(new Set(manifest.map(m=>m.slug)).size!==20)throw Error('请重新核对官方账户范围')
const apply=process.argv[2]==='--apply'
execFileSync('/usr/bin/ssh',['-o','BatchMode=yes','-o','ConnectTimeout=10','xiong',
 'cd /opt/chives-hub/stage && runuser -u chives-hub-stage -- /usr/bin/node official-reconcile.mjs'+(apply?' --apply':'')],
 {input:JSON.stringify({manifest,bars}),stdio:['pipe','inherit','inherit'],timeout:300000})
