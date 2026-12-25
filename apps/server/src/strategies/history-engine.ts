import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';

function count(dir:string, pattern:RegExp){
  try{return readdirSync(dir).filter(name=>pattern.test(name)).length;}
  catch{return 0;}
}

export function historyEngineStatus(root:string,openingDir:string){
  const archive=join(root,'runtime','research-factors','windows');
  const bars=count(archive,/^\d{4}-\d{2}\.bin$/);
  let through:string|undefined,riskCached=false,distributionsCached=false;
  function verified(file:string,meta?:{bytes:number;sha256:string}){
    if(!meta||!(meta.bytes>0&&meta.bytes<=8388608))return false;
    try{
      const path=join(archive,file);
      return statSync(path).size===meta.bytes&&createHash('sha256').update(readFileSync(path)).digest('hex')===meta.sha256;
    }catch{return false;}
  }
  try{
    const index=JSON.parse(readFileSync(join(archive,'index.json'),'utf8'));
    if(index.schema==='opening-impact-v1'&&/^\d{4}-\d{2}-\d{2}$/.test(index.through)&&index.months?.[index.through.slice(0,7)])
      through=index.through;
    if(through){
      riskCached=verified('opening-risk.json.gz',index.openingRisk);
      distributionsCached=verified('distributions.json.gz',index.distributions);
    }
  }catch{/* The manifest is fetched lazily by the first trial. */}
  const books=count(openingDir,/^\d{4}-\d{2}-\d{2}$/);
  try{
    const config=JSON.parse(readFileSync(join(root,'config','history-execution.json'),'utf8'));
    const profiles=['ideal','standard','conservative','severe'].map((key,i)=>{
      const [slip,cap]=config[key];
      const current=config.calibration?.slipBps[key]??slip;
      if(![slip,cap,current].every(n=>Number.isInteger(n)&&n>0&&n<=10000))throw Error('invalid profile');
      return ['较理想','标准','保守','严苛'][i]+' '+current/100+'% / '+cap/100+'%'+
        (current!==slip?'（'+config.calibration.effective+' 前为 '+slip/100+'%）':'');
    });
    const installed=['opening_windows.py','fund_lab_execution.py','fund_lab.py','fund_history.py'].every(name=>statSync(join(root,'scripts',name)).isFile());
    return {installed,bars,books,profiles,through,riskCached,distributionsCached};
  }catch{return {installed:false,bars,books,profiles:[]};}
}
