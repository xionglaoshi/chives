import type {DatabaseSync} from 'node:sqlite';
import {shanghaiDayKey} from '../time.js';

function titleForDay(day:string, title:string):string {
  const [year,month,date]=day.split('-').map(Number);
  const prefix=`${year}年${month}月${date}日`;
  // Normalize an existing prefix for this issue only. Other dates can be part of a task name.
  const sameDay=new RegExp(`^(?:${year}\\s*年\\s*)?0?${month}\\s*月\\s*0?${date}\\s*日\\s*|`+
    `^${day}(?!\\d)\\s*`,'u');
  return prefix+title.trim().replace(sameDay,'');
}

/** Derive the issue date from the run, even if a report finishes or is restored on another day. */
export function routineCompletionTitle(db:DatabaseSync, id:string, taskId:string, title:string):string {
  const archive=/^archive(?:-report)?:(\d{4}-\d{2}-\d{2})$/u.exec(taskId);
  if(archive && (!id.startsWith('completed:') || id==='completed:archive:'+archive[1] || id==='completed:'+taskId))return titleForDay(archive[1]!,title);
  // A later assignment in the same chat segment gets its own per-user-message receipt.
  if(id.startsWith('completed:') && id!=='completed:'+taskId)return title;
  const run=db.prepare(`SELECT t.started_at,
    (SELECT json_extract(meta,'$.title') FROM messages WHERE task_id=t.id AND role='system'
     AND kind='proactive' AND json_extract(meta,'$.origin')='routine' ORDER BY seq LIMIT 1) AS original_title
    FROM tasks t WHERE t.id=? AND t.origin='routine'`).get(taskId);
  if(!run)return title;
  const at=new Date(String(run.started_at));
  if(!Number.isFinite(at.getTime()))return title;
  const name=typeof run.original_title==='string' && run.original_title.trim() ? run.original_title : title;
  return titleForDay(shanghaiDayKey(at),name);
}

/** Only revise the stored title. Both inboxes point to this receipt and keep their read state. */
export function backfillRoutineCompletionTitles(db:DatabaseSync):void {
  const update=db.prepare('UPDATE notifications SET title=? WHERE id=?');
  for(const n of db.prepare(`SELECT n.id,n.task_id,n.title FROM notifications n LEFT JOIN tasks t ON t.id=n.task_id
    WHERE n.inbox_kind='completion' AND (t.origin='routine' OR n.task_id LIKE 'archive:%' OR n.task_id LIKE 'archive-report:%')`).all()){
    const title=routineCompletionTitle(db,String(n.id),String(n.task_id),String(n.title));
    if(title!==n.title)update.run(title,n.id!);
  }
}
