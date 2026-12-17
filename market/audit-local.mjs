import {readFileSync} from 'node:fs'
import {audit,project} from './ledger.mjs'
const read=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url)))
for(const {botId} of read('config/fund-strategies.json')){
 const {days}=read('bots/'+botId+'/fund/account.json').state
 try{
  const data=audit(days.map(project))
  console.log(botId,data.length,data.at(-1)?.nav,data.filter(d=>d.rebalance).length)
 }catch(e){console.error(botId,e.message);process.exitCode=1}
}
