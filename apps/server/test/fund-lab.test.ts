import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FundLab,verifiedEdit,type Study} from '../src/strategies/fund-lab.js';

it('requires a native independently replayable proposal with no proxy fills',()=>{
  const prior={annual:.05,accuracy:.4,proxy:0,drawdown:.1};
  const improved={...prior,annual:.08,accuracy:.6,exitDays:20,exits:30};
  const candidate={id:'v',reason:'待独立回放',config:['native','native','volumeRatio',1.6, 'default',{}],
    recent:improved,full:improved,stress:improved,early:improved,fullStress:improved,worst:.02,years:[improved,improved]};
  const study={proposal:'v',baseline:{recent:prior,full:prior},candidates:[candidate]} as unknown as Study;
  expect(verifiedEdit(study)).toMatchObject({field:'volumeRatio',value:1.6});
  expect(verifiedEdit({...study,proxy:true})).toBeUndefined();
  improved.proxy=1;
  expect(verifiedEdit(study)).toBeUndefined();
  improved.proxy=0;
  candidate.config[1]='pathmodel';
  expect(verifiedEdit(study)).toBeUndefined();
});
it('deduplicates runs, carries a hypothesis, retries failed funds and rejects obsolete versions',async()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-fundlab-'));
  mkdirSync(join(root,'scripts'));
  writeFileSync(join(root,'scripts/fund_lab.py'),`import sys,json
for item in json.load(sys.stdin)['items']:
 if item['strategy']=='bad':
  print(json.dumps(dict(strategy='bad',error='missing')))
  continue
 if item['round']==2:assert item['previous'][0]=='winner'
 print(json.dumps(dict(**item,through='2026-12-15',leader='x',candidates=[dict(id='x',config=['winner','split'],hypothesis='test',reason='ok')])))
`);
  let now=Date.parse('2026-12-16T11:00Z');
  const data=new Map<string,unknown>();
  const targets=['ma','bad'].map(strategy=>({strategy,id:strategy,version:'v1',native:{}}));
  const lab=new FundLab({get:<T>(k:string)=>data.get(k) as T|undefined,set:(k,v)=>{data.set(k,v);}},
    root,'unused',()=>new Date(now),()=>targets,()=>undefined);
  const tick=()=>lab.tick('2026-12-15');
  const done=async(n:number)=>expect.poll(()=>lab.view('ma','v1')?.history.length,{timeout:5000}).toBe(n);
  try{
    tick();tick();await done(1);
    await expect.poll(()=>lab.view('bad','v1')?.status).toBe('failed');
    expect(lab.view('ma','v2')?.report).toBeUndefined();
    await new Promise(resolve=>setTimeout(resolve,100));
    tick();expect(lab.view('ma','v1')?.status).toBe('done');
    now+=7*86400000;tick();await done(2);
    expect(lab.view('ma','v1')?.report?.round).toBe(2);
    await new Promise(resolve=>setTimeout(resolve,100));
    now+=7*86400000;tick();targets[0]!.version='v2';
    await expect.poll(()=>lab.view('ma','v2')?.status).toBe('failed');
  }finally{lab.stop();rmSync(root,{recursive:true,force:true});}
});
