import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import type {Store} from '../store/index.js';
import type {TaskLogDto} from '../api/protocol.js';

const key=(kind:string,id:string)=>'task.history/'+kind+'/'+id;
const limit=100;

// Keep a bounded history for services which otherwise overwrite their latest result.
// Routine messages, condition events, advice and archive reports already have durable rows.
export function recordRun(store:Store,kind:string,id:string,row:TaskLogDto){
  const k=key(kind,id),old=store.settings.get<TaskLogDto[]>(k)??[];
  store.settings.set(k,[row,...old.filter(r=>r.at!==row.at||r.title!==row.title)].slice(0,limit));
}

export function weeklyLog(r:{at:string;from?:string;through?:string;status:string;finding?:string;message?:string;proposal?:string}):TaskLogDto{
  const titles:Record<string,string>={started:'已发起复盘',proposed:'已提出草案',reviewed:'已复盘',failed:'复盘失败',cancelled:'复盘已取消'};
  return {at:r.at,title:titles[r.status]??'策略复盘',detail:[r.from&&r.through&&r.from+' 至 '+r.through,r.finding,r.message,
    r.proposal&&'草案 '+r.proposal+'，须验证通过后才能换版。'].filter(Boolean).join('\n')||'等待复盘回执'};
}

export function taskLogs(store:Store,dataDir:string,kind:string,id:string,estimates?:()=>TaskLogDto[]){
  const db=store.db,logs=store.settings.get<TaskLogDto[]>(key(kind,id))??[];
  function add(row:TaskLogDto){
    if(!logs.some(r=>r.at===row.at&&r.title===row.title&&r.detail===row.detail))logs.push(row);
  }
  function result(taskId:unknown){
    if(!taskId)return '';
    const task=store.tasks.get(String(taskId));
    const msg=db.prepare(`SELECT content FROM messages WHERE task_id=? AND role='bot' AND kind IN ('text','deliverable')
      AND trim(content)!='' ORDER BY seq DESC LIMIT 1`).get(String(taskId));
    return [msg?.content,task?.errorCode].filter(Boolean).join('\n');
  }
  if(kind==='routine'){
    for(const r of db.prepare(`SELECT t.id,t.status,t.started_at,t.ended_at,json_extract(m.meta,'$.manual') manual
      FROM tasks t JOIN messages m ON m.task_id=t.id WHERE t.origin='routine' AND m.kind='proactive'
      AND json_extract(m.meta,'$.routineId')=? ORDER BY t.started_at DESC LIMIT 100`).all(id)){
      const status:Record<string,string>={done:'完成',running:'运行中',failed:'失败',cancelled:'已取消',interrupted:'已中断'};
      add({at:String(r.started_at),title:(r.manual?'手动执行':'定时执行')+' · '+(status[String(r.status)]??'待核'),
        detail:result(r.id)||'尚无结果正文'});
    }
  }else if(kind==='technical'){
    const check=db.prepare('SELECT checked_at,state,bar_time FROM technical_watches WHERE code=?').get(id);
    if(check?.checked_at&&!logs.some(r=>r.at===check.checked_at))add({at:String(check.checked_at),title:'行情检查',
      detail:[check.state,check.bar_time&&'最近 K 线 '+check.bar_time].filter(Boolean).join(' · ')});
    for(const r of db.prepare('SELECT * FROM technical_events WHERE code=? ORDER BY created_at DESC LIMIT 100').all(id)){
      const answer=result(r.task_id);
      add({at:String(r.created_at),title:String(r.title),detail:answer||String(r.summary)+(r.delivered?'':' · 待处理')});
    }
  }else if(kind==='watch'){
    for(const r of db.prepare(`SELECT * FROM watch_events WHERE watch_id=? AND kind IN ('triggered','trigger_queued','sync_error','expired')
      ORDER BY id DESC LIMIT 100`).all(id)){
      const titles:Record<string,string>={triggered:'条件已触发',trigger_queued:'等待处理',sync_error:'同步失败',expired:'已到期'};
      add({at:String(r.created_at),title:titles[String(r.kind)]!,detail:[r.detail,result(r.task_id)].filter(Boolean).join('\n')||'无其他回执'});
    }
  }else if(kind==='fund-review'){
    const last=store.settings.get<Parameters<typeof weeklyLog>[0]>('fund.optimization/'+id);
    if(last)add(weeklyLog(last));
  }else if(kind==='archive'){
    try{for(const row of estimates?.()??[])add(row);}
    catch{add({at:'',title:'测算记录不可读',detail:'请核对本机测算文件或备份，档案整理记录仍可查看。'});}
    const path=join(dataDir,'user-archive-state');
    if(existsSync(path))for(const file of readdirSync(path).filter(s=>/^\d{4}-\d\d-\d\d-report\.json$/.test(s)).sort().reverse().slice(0,limit)){
      try{
        const report=JSON.parse(readFileSync(join(path,file),'utf8'));
        if(typeof report.at!=='string'||typeof report.report!=='string')throw Error('invalid report');
        add({at:report.at,title:file.slice(0,10)+' 档案整理',detail:report.report});
      }catch{add({at:file.slice(0,10),title:'档案报告不可读',detail:'请核对本机档案报告或备份。'});}
    }
  }else if(kind==='advisor-service'&&id==='suggestions'){
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reasoning_events'").get()){
      const attempts=db.prepare(`SELECT e.at,json_extract(c.assignment,'$.question') question,
        json_extract(e.data,'$.reason') reason FROM reasoning_events e JOIN reasoning_cases c ON c.id=e.case_id
        WHERE c.owner='advisor' AND c.message IS NULL AND e.kind='archived' ORDER BY e.seq DESC LIMIT 30`).all();
      for(const item of attempts)add({at:String(item.at),title:'研究未提交',
        detail:[item.question,item.reason].filter(Boolean).join('\n')||'未通过审核，本次未发送建议。'});
    }
    for(const r of db.prepare(`SELECT l.at,json_extract(l.record,'$.title') title,m.content FROM inspiration_log l
      JOIN messages m ON m.id=l.id WHERE l.bot='advisor' ORDER BY l.at DESC LIMIT 100`).all())
      add({at:String(r.at),title:String(r.title),detail:String(r.content)});
  }else if(kind==='advisor-service'){
    const r=store.settings.get<{at:string;day:string;sent?:number[];unfilled?:number[]}>('advisor.daily.'+(id==='morning'?'brief':'review'));
    if(r&&!logs.some(row=>row.at===r.at))add({at:r.at,title:r.day+' 服务记录',detail:id==='morning'?'已保存盘前资料':
      '已提交时段 '+(r.sent?.join('、')||'无')+'，未提交时段 '+(r.unfilled?.join('、')||'无')});
  }
  return logs.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,limit);
}
