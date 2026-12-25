import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FundLab,verifiedEdit,type Study} from '../src/strategies/fund-lab.js';

it('requires a native independently replayable proposal with no proxy fills',()=>{
  const prior={annual:.05,accuracy:.4,proxy:0,drawdown:.1};
  const improved={...prior,annual:.08,accuracy:.6,exitDays:20,exits:30};
  const scenarios=(m:typeof prior)=>Object.fromEntries(['ideal','standard','conservative','severe'].map(scenario=>[scenario,{...m,scenario}]));
  const candidate={scenarios:scenarios(improved),id:'v',reason:'待独立回放',config:['native','native','volumeRatio',1.6, 'default',{}],
    recent:improved,full:improved,stress:improved,early:improved,fullStress:improved,worst:.02,years:[improved,improved]};
  const study={proposal:'v',baseline:{recent:prior,full:prior,scenarios:scenarios(prior)},candidates:[candidate]} as unknown as Study;
  expect(verifiedEdit(study)).toMatchObject({field:'volumeRatio',value:1.6});
  const capacityPct={standard:100,moderate:75,conservative:50,severe:25};
  const depthMetrics=Object.fromEntries(Object.entries(capacityPct).map(([scenario,depthCapacityPct])=>
    [scenario,{...improved,scenario,depthCapacityPct}]));
  const depth:Study={...study,executionMode:'depth',start:'2023-12-25',through:'2026-12-24',
    depthSource:{start:'2023-12-25',through:'2026-12-24',schema:'visible-book-v1',sha256:'a'.repeat(64),sessions:5,observations:10,capacityPct},
    baseline:{...study.baseline,scenarios:depthMetrics},candidates:[{...study.candidates[0]!,scenarios:depthMetrics}]};
  expect(verifiedEdit(depth)).toMatchObject({field:'volumeRatio'});
  expect(verifiedEdit({...depth,depthSource:{...depth.depthSource!,sessions:0}})).toBeUndefined();
  expect(verifiedEdit({...depth,start:'2024-01-01'})).toBeUndefined();
  expect(verifiedEdit({...depth,baseline:study.baseline})).toBeUndefined();
  expect(verifiedEdit({...depth,depthSource:{...depth.depthSource!,capacityPct:{...capacityPct,severe:100}}})).toBeUndefined();
  expect(verifiedEdit({...study,proxy:true})).toBeUndefined();
  expect(verifiedEdit({...study,baseline:{...study.baseline,reserveGaps:1}})).toBeUndefined();
  const selected=study.candidates[0]!;
  const conservative={...selected.scenarios!.conservative!,exclusions:{unverifiedAction:1}};
  const withScenario=(change:Partial<typeof conservative>)=>({...study,candidates:[{...selected,
    scenarios:{...selected.scenarios,conservative:{...selected.scenarios!.conservative!,...change}}}]});
  expect(verifiedEdit(withScenario({proxy:1}))).toBeUndefined();
  expect(verifiedEdit(withScenario({scenario:'ideal'}))).toBeUndefined();
  expect(verifiedEdit(withScenario({exclusions:{unverifiedAction:1}}))).toBeUndefined();
  expect(verifiedEdit({...study,baseline:{...study.baseline,scenarios:{}}})).toBeUndefined();
  expect(verifiedEdit({...study,candidates:[{...selected,scenarios:{conservative}}]})).toBeUndefined();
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
  print(json.dumps(dict(id=item['id'],strategy='bad',error='missing')))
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
it('isolates native replicas and discards mismatched or stale replies',async()=>{
  const root=mkdtempSync(join(tmpdir(),'chives-replicas-'));
  mkdirSync(join(root,'scripts'));
  writeFileSync(join(root,'scripts/fund_lab.py'),`import sys,json
req=json.load(sys.stdin)
for item in reversed(req['items']):
 k=item['id']
 item.update(through=req['through'], candidates=[])
 if k=='error':item['error']='no data'
 if k=='swap':item['instanceId']='inst-one'
 if k=='old':item['through']='2026-12-14'
 if k=='missing':del item['id']
 print(json.dumps(item))
`);
  const data=new Map<string,unknown>(),accepted:string[]=[];
  const targets=['one','two','error','swap','old','missing','mode','param'].map((id,i)=>({
    id,instanceId:'inst-'+id,strategy:'ma',version:'v',native:{period:i+1},executionMode:i===1?'depth' as const:'standard' as const}));
  const lab=new FundLab({get:<T>(k:string)=>data.get(k) as T|undefined,set:(k,v)=>{data.set(k,v);}},
    root,'unused',()=>new Date(),()=>targets,t=>{accepted.push(t.id);return undefined;});
  try{
    lab.tick('2026-12-15');
    targets[6]={...targets[6]!,executionMode:'depth'};
    targets[7]={...targets[7]!,native:{period:99}};
    const view=(id:string)=>lab.view(id,'v','inst-'+id);
    await expect.poll(()=>view('missing')?.status,{timeout:5000}).toBe('failed');
    expect(accepted).toEqual(['two','one']);
    expect(view('two')?.report?.executionMode).toBe('depth');
    expect(view('one')?.report?.instanceId).toBe('inst-one');
    expect(lab.view('one','v','reinstalled')).toBeUndefined();
    for(const t of targets.slice(2))expect(view(t.id)?.status).toBe('failed');
  }finally{lab.stop();rmSync(root,{recursive:true,force:true});}
});
