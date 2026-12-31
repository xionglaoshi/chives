import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {callGateway} from '../dashboard/gateway.js';
import {localTime,type WaveFund} from './fund.js';

export type TradingProbe = {
  id:string; name:string; enabled:boolean; busySince?:number; checked?:number;
} & (NonNullable<ReturnType<WaveFund['tradingEvidence']>>|{blocked:string;minute?:never});
type Report = {pid:number;at:number;stage:string;power:string;
  accounts:Record<string,{label:string;issue:boolean}>;
  problems?:Record<string,string>;restarts?:number[];events:Array<{key:string;text:string}>};
type Hooks = {
  collect:(date:string,prior:string|undefined)=>TradingProbe[];
  prior:(date:string)=>string|undefined;
  cursor:()=>string|undefined|null;
  alert:(key:string,text:string)=>void;
  wake:()=>void;
  testInputs:(date:string,prior:string,minute:boolean)=>Promise<{common:string;minute:string}>;
};

// A shared read-only check. Preview must not populate execution quotes or freeze the live universe.
export async function checkTradingInputs(root:string,url:string,date:string,prior:string,minute:boolean){
  const result={common:'',minute:''};
  try{
    const response=await callGateway<{quotes:{code:string;price:number;quote_time:string}[]}>(
      {baseUrl:url,timeoutMs:6000},'market_quote',{codes:['000300.SH']});
    const q=response.data.quotes.find(q=>q.code==='000300.SH');
    const at=Date.parse(q?.quote_time??'');
    if(!q||!(q.price>0&&Number.isFinite(at)&&at<=Date.now())||
       ![prior,date].includes(localTime(new Date(at)).slice(0,10)))result.common='行情日期或价格待核';
  }catch{result.common='行情源未通过盘前检查';}
  if(minute)try{
    const {checkMorningModel,referencePreview}=await import('./morning-feed.js');
    checkMorningModel(root,date,prior);
    if(!Object.keys(await referencePreview(root,date,prior)).length)result.minute='早盘参考资料为空';
  }catch{result.minute='早盘模型或参考资料待核';}
  return result;
}

export class TradingWatch {
  private timer?:NodeJS.Timeout;
  private lastWake=0;
  private report:Report|undefined;
  private started=0;
  private probeStart=0;
  private inputs:{key:string;at:number;common:string;minute:string}|undefined;
  private testing='';
  private fault=false;

  constructor(private dir:string,private hooks:Hooks){}
  start(){
    this.started=Date.now()/1000;
    const update=()=>{
      try{this.poll(Date.now()/1000);}
      catch{
        if(!this.fault){
          try{this.hooks.alert('io-'+this.started,'交易监护回执不可读写，请检查本机运行目录。');}
          catch{console.warn('[trading-guard] 监护回执或通知写入失败');}
          this.fault=true;
        }
      }
    };
    update();
    this.timer=setInterval(update,5000);
    this.timer.unref();
  }
  stop(){clearInterval(this.timer);}
  status(stamp=Date.now()/1000){
    const r=this.report;
    if(!r||stamp-r.at>45)return;
    return r;
  }
  poll(stamp:number){
    this.started ||= stamp;
    let report:Report|undefined;
    try{
      const r=JSON.parse(readFileSync(join(this.dir,'trading-guard.json'),'utf8')) as Report;
      if(r.pid===process.pid&&Math.abs(stamp-r.at)<=45&&Array.isArray(r.events)&&r.accounts)report=r;
    }catch{/* The supervisor starts its first check after the server is ready. */}
    this.report=report;
    if(report){
      const cursor=this.hooks.cursor();
      const events=report.events;
      for(const event of events.slice(events.findIndex(e=>e.key===cursor)+1))this.hooks.alert(event.key,event.text);
      if(['休市','午休','日历待核'].includes(report.stage)){
        this.fault=false;
        return;
      }
    }else if(stamp-this.started>55&&!this.fault){
      this.hooks.alert('guard-'+this.started,'独立交易监护未返回状态，请查看本地服务。');
      this.fault=true;
    }
    const date=localTime(new Date(stamp*1000)).slice(0,10);
    const prior=this.hooks.prior(date);
    const accounts=this.hooks.collect(date,prior);
    if(!report){
      // Do not show a successful preflight before the supervisor confirms its time window.
      for(const row of accounts)Object.assign(row,{preparing:true});
    }
    if(prior&&report&&['盘前','午后准备'].includes(report.stage)&&accounts.some(r=>r.enabled)){
      const minute=accounts.some(r=>r.enabled&&r.minute);
      const key=[date,prior,report.stage,minute].join('/');
      if(this.testing!==key&&(!this.inputs||this.inputs.key!==key||stamp-this.inputs.at>=60)){
        this.testing=key;
        this.probeStart=stamp;
        void this.hooks.testInputs(date,prior,minute)
          .catch(()=>({common:'行情检查失败',minute:''}))
          .then(result=>{
            if(this.testing===key){this.inputs={key,at:stamp,...result};this.testing='';}
          });
      }
      for(const row of accounts)if(row.enabled&&!row.blocked){
        if(this.inputs?.key!==key||stamp-this.inputs.at>105){
          if(stamp-this.probeStart>45)row.blocked='盘前数据检查超时';
          else Object.assign(row,{preparing:true});
        }else row.blocked=this.inputs.common||(row.minute?this.inputs.minute:'');
      }
    }
    const file=join(this.dir,'trading-pulse.json');
    writeFileSync(file+'.tmp',JSON.stringify({pid:process.pid,at:stamp,accounts}),{mode:0o600});
    renameSync(file+'.tmp',file);
    if(report)this.fault=false;
    if(report&&stamp-this.lastWake>=20&&accounts.some(row=>
      row.enabled&&!row.minute&&report.accounts[row.id]?.issue&&
      (!row.blocked||row.blocked==='经营任务执行失败'))){
      this.lastWake=stamp;
      this.hooks.wake();
    }
  }
}
