import type {Store} from '../store/index.js';
import {advisorSchedule} from './advisor-topics.js';
import {beijingDay} from './service.js';

const dateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const morningKey = 'advisor.daily.brief';
const reviewKey = 'advisor.daily.review';

export class AdvisorDaily {
  constructor(private store: Store, private now:()=>Date, private prepare:(at:Date)=>Promise<unknown>) {}

  async tick(allowed:(id:string)=>boolean=()=>true) {
    const at=this.now(), day=beijingDay(at), time=dateTime.format(at);
    if(allowed('morning') && time>='08:30' && time<'09:00' && this.last(morningKey)?.day!==day){
      const facts=await this.prepare(at);
      this.store.settings.set(morningKey,{day,at:at.toISOString(),facts});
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
    const sent=slots.map(row=>Number(row.hour)).filter(hour=>hour>=9&&hour<=18);
    this.store.settings.set(reviewKey,{day,at:at.toISOString(),sent,final,
      unfilled:Array.from({length:10},(_,i)=>i+9).filter(hour=>!sent.includes(hour)),tracking});
  }

  last(key:typeof morningKey|typeof reviewKey) {
    return this.store.settings.get<{day:string;at:string;final?:boolean}>(key);
  }
}
