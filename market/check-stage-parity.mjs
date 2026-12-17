// From the repository root, pass an SSH alias and an isolated server dist directory.
// Reads the staging deployment only. No configuration files, accounts or credentials are returned.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const [host,dist]=process.argv.slice(2)
assert(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)&&dist,'需要 SSH 别名和独立 server dist 路径')
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
const scratch=mkdtempSync(join(tmpdir(),'hub-schema-'))
process.on('exit',()=>rmSync(scratch,{recursive:true,force:true}))
execFileSync(process.execPath,['market/build-schema.mjs',scratch])
const compiled=['distribution-notice','fund-execution','operating-rules']
const modules=('account-admin activity archive-store budget closure cohort community-catalog distributions eligibility '+
 'exit-replay history ledger matching notices oidc opening-books profile probe-opening public rank receive reference release-rules '+
 'repository restore-clones restore-guard restore-signing-test seals service signed-catalog verify-batch verify').split(' ')
const files=new Map([['stage/package-schema.mjs',join(scratch,'package-schema.mjs')],['stage/validate-package.mjs','market/validate-package.mjs']])
for(const name of ['casdoor-login.html','casdoor-panel.mjs','casdoor-stage.mjs','casdoor-stage.json',
 'login-panel.mjs','login.css','login.mjs','casdoor-callback-test.mjs','check-casdoor.sh'])
 files.set('casdoor-4.37.0/'+name,'market/'+name)
for(const name of modules)files.set('stage/'+name+'.mjs','market/'+name+'.mjs')
for(const name of compiled)files.set('stage/'+name+'.mjs',join(dist,'strategies',name+'.js'))
for(const name of ['check-restore.sh','db.sh','init-db.sh','schema.sql','package-lock.json'])
 files.set(name==='package-lock.json'?'stage/'+name:name,'market/'+name)
for(const name of ['','-db','-books','-verify']){
 const prefix='chives-hub'+name+'@.'
 for(const suffix of ['service',...['-books','-verify'].includes(name)?['timer']:[]])
  files.set('/etc/systemd/system/'+prefix+suffix,'market/'+prefix+suffix)
}
const ssh=script=>execFileSync('ssh',['-oBatchMode=yes','-oConnectTimeout=10',host,'bash -se'],{
 input:'set -o pipefail\ncd /opt/chives-hub\n'+script+'\n',encoding:'utf8',timeout:60000}).trim()
const lines=ssh('sha256sum '+[...files.keys()].join(' ')+'\ncat stage/package.json').split('\n')
for(const [remote,local] of files){
 const expected=createHash('sha256').update(readFileSync(local)).digest('hex')
 assert.equal(lines.shift(),expected+'  '+remote,'文件不一致 '+remote)
}
const {scripts:localTasks,...localPkg}=JSON.parse(readFileSync('market/package.json'))
const {scripts:remoteTasks,...remotePkg}=JSON.parse(lines.join('\n'))
assert.deepEqual(remotePkg,localPkg)
const {test:localTest,...localHooks}=localTasks,{test:remoteTest,...remoteHooks}=remoteTasks
assert.deepEqual(remoteHooks,localHooks)
console.log('matched files',files.size,'including compiled strategies',compiled.length,'test command differs',localTest!==remoteTest)
const state=ssh(`
for unit in chives-hub@stage chives-hub-db@stage chives-hub-verify@stage.timer chives-hub-books@stage.timer chives-market.timer; do
 systemctl is-active --quiet "$unit" || { echo "$unit inactive" >&2; exit 1; }
done
test "$(systemctl show -p User --value chives-hub@stage)" = chives-hub-stage
test "$(systemctl show -p WorkingDirectory --value chives-hub@stage)" = /opt/chives-hub/stage
curl -fsS --max-time 5 http://127.0.0.1:18647/v1/health
echo
bash db.sh stage -Atc "select json_build_object('benchmark',max(day),'verified',(select count(*) from settlements where verified),'scores',(select count(*) from rankings),'sampleDays',(select count(*) from clone_verified_days)) from benchmark_archive"
node stage/archive-store.mjs stage signed list | node -e "const x=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify({signed:x.keys.length,days:x.days.length,missing:x.days.reduce((n,d)=>n+(d.state==='ready'?0:d.missing?.length??x.keys.length),0)}))"
node stage/archive-store.mjs stage signed openings | node -e "const x=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify({openings:x.total,missing:x.missing.length}))"
`).split('\n').map(line=>JSON.parse(line))
assert.equal(state.length,4)
assert.equal(state[0].stage,true)
assert.equal(state[2].signed,JSON.parse(readFileSync('config/fund-strategies.json')).length)
console.log(JSON.stringify({health:state[0],ledger:state[1],close:state[2],opening:state[3]}))
console.log('Deployment comparison only. Missing evidence, login readiness and production release require separate acceptance.')
