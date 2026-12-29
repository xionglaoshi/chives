import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {z} from 'zod';
import {sha,type Tape} from './minute-tape.js';

const date=z.iso.date();
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const vector=z.array(z.number()).max(41);
const regression=z.strictObject({columns:z.array(z.string()).max(40),median:vector,lo:vector,hi:vector,
  mean:vector,sd:vector,beta:vector});
const modelPair=z.strictObject({month:z.string(),firstSignal:date,lastTraining:date.nullable(),
  samples:z.int().nonnegative(),seal1:regression.optional(),seal2:regression.optional()});
const row=(width:number)=>z.array(z.number().nullable()).length(width);
const code=z.string().regex(/^(00|60)\d{4}$/);
const data=z.strictObject({schema:z.literal(1),date,prior:date.nullable(),marketSha:digest,indexSha:digest,
  model:modelPair.nullable(),stocks:z.record(code,row(14)),
  frames:z.record(z.string().regex(/^(575|580|585|590|595|600)$/),z.record(code,row(7)))});
export type MorningFactors=z.infer<typeof data>&{sha:string};
const names='m age cap gap gain pull dev impulse lvol todayhit last5 lvolshrink lvr5 push thrust osc slope lturnover idx hot market ym yp peerret peerpos lpeerup lpeerhit firsttouch lbreaks lockbars prevsealed yseal r1 r5 r20 sig20 lto1 lh20 persist streak'.split(' ');

export function checkFactors(raw:unknown,t:Tape,calendar:readonly string[],at=900):MorningFactors{
  const f=data.parse(raw),i=calendar.indexOf(t.date),pair=f.model;
  if(i<0||f.date!==t.date||f.marketSha!==t.sha||f.indexSha!==t.benchmarkSha||
    f.prior!==(calendar[i-1]??null)||Object.keys(f.frames).some(k=>Number(k)>at))
    throw Error('早盘因子日期、分钟或输入指纹不符 '+t.date);
  if(pair){
    if(pair.firstSignal>t.date||pair.month!==pair.firstSignal.slice(0,7)||
       (pair.samples>0&&(!pair.lastTraining||pair.lastTraining>=(calendar[i-2]??'')))||
       (pair.samples>=180)!==!!(pair.seal1&&pair.seal2)||
       (pair.samples<180&&!!(pair.seal1||pair.seal2)))throw Error('训练样本未隔离或双评分不完整');
    for(const [m,n] of [[pair.seal1,18],[pair.seal2,40]] as const){
      if(!m)continue;
      if(m.columns.join(' ')!==names.slice(0,n).join(' ')||m.beta.length!==n+1||
         [m.lo,m.hi,m.mean,m.sd,m.median].some(v=>v.length!==n)||
         m.sd.some(v=>v<=0)||m.lo.some((v,i)=>v>m.hi[i]!))throw Error('早盘评分向量异常');
    }
  }
  return {...f,sha:sha(JSON.stringify(f))};
}
export function factorLoader(dir:string,dates:string[]){
  const first=date.parse(dates[0]);
  const root=join(dir,'momentum',first);
  let manifest:Record<string,string>;
  try{manifest=z.record(date,digest).parse(JSON.parse(readFileSync(join(root,'manifest.json'),'utf8')));}
  catch{throw Error('缺少完整的早盘模型和因子清单 '+first);}
  return (t:Tape)=>{
    if(!manifest[t.date])throw Error('缺少早盘因子 '+t.date);
    const raw=readFileSync(join(root,t.date+'.json.gz'));
    if(sha(raw)!==manifest[t.date])throw Error('早盘因子指纹变化 '+t.date);
    return checkFactors(JSON.parse(gunzipSync(raw,{maxOutputLength:16*1024*1024}).toString('utf8')),t,dates);
  };
}
export function score(model:z.infer<typeof regression>|undefined,values:number[]){
  if(!model)return .5;
  let z=model.beta[0]!;
  for(let i=0;i<model.columns.length;i++){
    const raw=Number.isFinite(values[i])?values[i]!:model.median[i]!;
    const value=Math.min(model.hi[i]!,Math.max(model.lo[i]!,raw));
    z+=Math.max(-3,Math.min(3,(value-model.mean[i]!)/model.sd[i]!))*model.beta[i+1]!;
  }
  return 1/(1+Math.exp(-Math.max(-20,Math.min(20,z))));
}
