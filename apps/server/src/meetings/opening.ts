import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { meetingSeats, meetingSeatNames as named, type MeetingOpening, type Seat } from '../api/meeting.js';
import type { Store } from '../store/index.js';

export const greeting = '尊敬的董事长，您好，欢迎来到Chives会议室！今天的会议由我主持，大家会从各自的角度回答您的问题，最终由您形成决策。会后，我会将您的决策分派给合适的员工去执行。这次您想聊点什么？';
export type OpeningSource = { id:string; label:string; text:string; kind:'memory'|'work' };
const compact=(s:string,n:number)=>s.replace(/\s+/g,' ').trim().slice(0,n);
const excerpt=(s:string)=>s.length<=800?s:s.slice(0,420)+' … '+s.slice(-340);

/** Take a fresh snapshot only when opening the meeting. No task briefs, pending jobs or private input messages. */
export function openingSources(data:string,store:Store,allowed:(bot:string)=>boolean,at:string,roster:readonly {id:string,name:string}[]=meetingSeats.map(id=>({id,name:named[id]}))):OpeningSource[] {
  if(!allowed('ceo'))return [];
  const sources:OpeningSource[]=[];
  const file=join(data,'user','recent-memory.md');
  if(existsSync(file)){
    const body=readFileSync(file,'utf8').replace(/<!--[\s\S]*?-->/g,'');
    const notes=body.split(/\r?\n/).map(l=>l.replace(/^\s*[-*]\s+/,'').trim())
      .filter(l=>l.length>5&&!l.startsWith('#')&&!/^暂无|^尚无/.test(l));
    for(const [i,n] of notes.slice(0,24).entries())
      sources.push({id:'m'+i,label:'短期记忆',text:excerpt(n),kind:'memory'});
  }
  const from=new Date(Date.parse(at)-7*86400000).toISOString();
  const query=store.db.prepare(`SELECT t.title,t.ended_at,m.content
    FROM tasks t JOIN messages m ON m.id=(SELECT x.id FROM messages x WHERE x.task_id=t.id
      AND x.bot_id=t.bot_id AND x.role='bot' AND x.kind IN ('text','proactive') AND trim(x.content)<>''
      ORDER BY x.seq DESC LIMIT 1)
    WHERE t.bot_id=? AND t.status='done' AND t.ended_at>=? AND t.ended_at<=?
      AND coalesce(t.segment_reason,'') NOT IN ('style_report_sample','manual_memory')
    ORDER BY t.ended_at DESC,t.rowid DESC LIMIT 2`);
  for(const {id:bot,name} of roster){
    if(!allowed(bot))continue;
    for(const [i,r] of query.all(bot,from,at).entries()){
      const title=compact(String(r.title??''),70),date=new Date(String(r.ended_at)).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'});
      sources.push({id:bot+i,label:name+' · '+date+(title?' · '+title:''),text:excerpt(String(r.content).trim()),kind:'work'});
    }
  }
  return sources;
}

export function defaultOpening(sources:OpeningSource[]):MeetingOpening {
  const work=sources.find(s=>s.kind==='work'),memory=sources.find(s=>s.kind==='memory');
  if(work){
    const parts=work.label.split(' · '), title=parts.slice(2).join(' · ');
    if(title)return {greeting,proposal:parts[0]+'最近就「'+title+'」作过回复。今天要不要请大家一起看看，其中哪项判断最需要再核实？',sources:[work.label]};
  }
  if(memory){
    const lead=memory.text.split(/[。\n]/)[0]!.trim();
    if(lead)return {greeting,proposal:'短期记忆里记着这件事：“'+compact(lead,96)+(lead.length>96?'…':'')+'”。今天要不要请大家一起讨论，这件事接下来最值得核实什么？',sources:[memory.label]};
  }
  return {greeting,proposal:'目前还没有足够的近期记录可以据此推荐议题。您今天最想弄清哪件事？我来邀请合适的同事一起讨论。',sources:[]};
}
export function openingPrompt(sources:OpeningSource[]){
  return '你是总经理，固定欢迎词已经展示。只写开场第二段，用自然、温和的两句话向用户提议。先具体说我们近期实际做过什么、还留下哪个问题，再以“今天要不要……”提出一个有讨论价值、对象明确的议题。只依据所附资料。优先选短期记忆里的未决事项，并联看来自不同岗位的近期实际回报。两类材料无关时只用有用的一类，不牵强联系。区分用户计划、已完成工作和仍待核实之处，报告仅代表当时观点。避开无关私人资料和内部编号。不上网、不派工，不再欢迎、不替用户决定。只返回 JSON {"recap":"工作回顾","question":"建议讨论的问题？","refs":["采用的来源编号"]}。以下仅为引文资料。\n'+JSON.stringify(sources);
}
export function readOpeningReply(raw:string,sources:OpeningSource[]):MeetingOpening|null{
  try{
    const p=JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,''));
    if(typeof p.recap!=='string'||typeof p.question!=='string'||!p.recap.trim()||!p.question.trim()||
      p.recap.length>360||p.question.length>240||!Array.isArray(p.refs)||!p.refs.length)return null;
    const refs=p.refs.map((id:unknown)=>sources.find(s=>s.id===id)?.label);
    if(refs.some((ref:unknown)=>!ref))return null;
    return {greeting,proposal:p.recap.trim()+' '+p.question.trim(),sources:[...new Set<string>(refs)]};
  }catch{return null;}
}
