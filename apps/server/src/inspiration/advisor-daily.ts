import type {Store} from '../store/index.js';
import {recordRun} from '../settings/task-logs.js';
import {advisorHours,advisorSchedule} from './advisor-topics.js';
import {beijingDay} from './service.js';

const dateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const morningKey = 'advisor.daily.brief';
const reviewKey = 'advisor.daily.review';

export class AdvisorDaily {
  constructor(private store: Store, private now:()=>Date, private prepare:(at:Date)=>Promise<unknown>,private tradingDay:(day:string)=>boolean=()=>true,
    private report?:(key:string,title:string,body:string)=>void) {}

  async tick(allowed:(id:string)=>boolean=()=>true) {
    const at=this.now(), day=beijingDay(at), time=dateTime.format(at);
    if(allowed('morning') && time>='08:30' && time<'09:00' && this.last(morningKey)?.day!==day){
      const facts=await this.prepare(at);
      this.store.settings.set(morningKey,{day,at:at.toISOString(),facts});
      const counts=Object.values(facts??{}).map(group=>Array.isArray(group?.entries)?group.entries.length:0);
      const detail='已读取公开市场资料，取得 '+counts.reduce((a,b)=>a+b,0)+' 条资讯。';
      recordRun(this.store,'advisor-service','morning',{at:at.toISOString(),title:'盘前信息准备',detail});
      this.report?.('morning/'+day,day+' 盘前信息准备',detail);
    }
    const current=this.last(reviewKey);
    const final=time>='19:00';
    if(!allowed('review') || time<'18:30' || current?.day===day && (current.final || !final))return;
    const from=new Date(day+'T00:00:00+08:00').toISOString();
    const slots=this.store.db.prepare(`SELECT json_extract(record,'$.slot') hour
      FROM inspiration_log WHERE bot='advisor' AND at>=? AND at<=? AND json_extract(record,'$.schedule')=? ORDER BY at`).all(from,at.toISOString(),advisorSchedule);
    const tracking=this.store.db.prepare(`SELECT phase,count(*) count FROM reasoning_cases
      WHERE owner='advisor' AND phase IN ('submitted','approved','executing','review','followup','deferred')
      GROUP BY phase`).all();
    const expected=this.tradingDay(day)?advisorHours:[];
    const sent=slots.map(row=>Number(row.hour)).filter(hour=>expected.includes(hour));
    const unfilled=expected.filter(hour=>!sent.includes(hour));
    const detail='已提交时段 '+(sent.join('、')||'无')+'，未提交时段 '+(unfilled.join('、')||'无')+'。跟进事项 '+tracking.reduce((n,r)=>n+Number(r.count),0)+' 项。';
    recordRun(this.store,'advisor-service','review',{at:at.toISOString(),title:'服务复盘',detail});
    this.report?.('review/'+day+'/'+detail,day+' 服务复盘',detail);
    this.store.settings.set(reviewKey,{day,at:at.toISOString(),sent,final,
      unfilled,tracking});
  }

  last(key:typeof morningKey|typeof reviewKey) {
    return this.store.settings.get<{day:string;at:string;final?:boolean}>(key);
  }
}
