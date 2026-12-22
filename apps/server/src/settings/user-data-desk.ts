import { execFile } from 'node:child_process';
import { existsSync, createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ServerResponse } from 'node:http';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { parseMeta } from '../store/messages.js';
import type { Store } from '../store/index.js';

const note = z.object({text:z.string().trim().min(1).max(600), refs:z.array(z.string()).min(1)});
const closed = z.object({id:z.string(), reason:z.string().trim().min(1).max(600), refs:z.array(z.string()).min(1)});
const reviewSchema = z.object({added:z.array(note), closed:z.array(closed)});
type Note = z.infer<typeof note>;
type Closure = z.infer<typeof closed>;
type Receipt = {job:string;through:number;added:Note[];retained:Note[];closed:Closure[]};
type EvidenceRow = {id:string;at:string;text:string;role:string;bot:string};
type MemoryState = {sources:EvidenceRow[];version:string;active:Record<string,Note>;body:string;through:number;receipt:Receipt|null};
export class UserDataDesk {
  constructor(private repo:string, private data:string, private store:Store, private allowedBots:()=>string[]) {}

  run<T>(action:string, body:unknown={}, output?:string):Promise<T> {
    const local=(process.platform==='win32'?'python':'python3');
    const python=process.env.CALENDAR_PYTHON??(existsSync(local)?local:'python3');
    return new Promise((resolve,reject)=>{
      const proc=execFile(python,[join(this.repo,'scripts/user_data_desk.py'),this.data,action,...(output?[output]:[])],
        {timeout:action==='export'?300000:60000,maxBuffer:32*1024*1024},(err,stdout,stderr)=>{
          if(err){reject(new AppError(409,'user_data',stderr.trim().split('\n').pop()?.slice(0,300)||'用户数据读取失败，请重试。'));return;}
          try{resolve(JSON.parse(stdout) as T);}catch{reject(new AppError(500,'user_data','未收到完整的本地数据回执。'));}
        });
      proc.stdin?.on('error',()=>{});proc.stdin?.end(JSON.stringify(body));
    });
  }

  async download(action:'download'|'export', body:unknown, response:ServerResponse){
    const temp=await mkdtemp(join(tmpdir(),'chives-export-'));
    try{
      const output=join(temp,'download');
      const {name,mime}=await this.run<{name:string;mime:string}>(action,body,output);
      response.writeHead(200,{'content-type':mime,'cache-control':'no-store','content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name)});
      await pipeline(createReadStream(output),response);
    }finally{await rm(temp,{recursive:true,force:true});}
  }

  private evidenceQuery() {
    const bots=this.allowedBots();
    const sql=` FROM messages m JOIN tasks t ON m.task_id=t.id
      WHERE m.kind='text' AND m.role IN ('user','bot') AND m.bot_id IN (${bots.map(()=>'?').join(',')})
      AND COALESCE(t.segment_reason,'') NOT IN ('manual_memory','style_report_sample')
      AND NOT EXISTS(SELECT 1 FROM messages u WHERE u.task_id=t.id AND u.id LIKE 'memory-refresh-%')`;
    return {sql,bots};
  }

  cutoff(){
    return Number(this.store.db.prepare('SELECT COALESCE(MAX(rowid),0) n FROM messages').get()?.n??0);
  }

  private rows(after:number,through:number){
    const {sql,bots}=this.evidenceQuery();
    const daily=this.store.settings.get<string>('ceo.archive.daily.through');
    const start=daily?new Date(Date.parse(daily+'T00:00:00+08:00')+86400000).toISOString():'';
    return this.store.db.prepare('SELECT m.id,m.bot_id bot,m.role,m.content text,m.meta,m.created_at at'+sql+
      ' AND m.rowid>? AND m.rowid<=? AND m.created_at>=? ORDER BY m.rowid').all(...bots,after,through,start).map(row=>{
      const meta=parseMeta(typeof row.meta==='string'?row.meta:null);
      const files=Array.isArray(meta?.attachments)?meta.attachments.flatMap(f=>f&&typeof f.name==='string'?[f.name]:[]):[];
      const text=String(row.text)+(files.length?'\n随消息提交的文件：'+files.join('、'):'');
      return {id:String(row.id),at:String(row.at),bot:String(row.bot),role:String(row.role),text};
    });
  }

  async discardInput(job:string) {
    await rm(join(this.data,'user-archive-state','desk',job+'-input.json'),{force:true});
  }

  async checkMemory(job:string,through:number){
    const state=await this.run<MemoryState>('memory-state',{job});
    if(state.sources.length||this.rows(state.through,through).length)return true;
    await this.run('memory-nochange',{job,through,version:state.version});
    return false;
  }

  async reviewMemory(job:string, through:number, review:(prompt:string)=>Promise<string>, assertActive:()=>void){
    const state=await this.run<MemoryState>('memory-state',{job});
    const summary=(r:Receipt)=>`短期记忆已整理。新增 ${r.added.length} 项，保留 ${r.retained.length} 项，结束 ${r.closed.length} 项。[查看整理回执](#/settings?tab=history)`;
    if(state.receipt?.job===job)return summary(state.receipt);
    const access=JSON.stringify(this.allowedBots());
    const rows=[...this.rows(state.through,through),...state.sources];
    const evidence=Object.fromEntries(rows.map(r=>[String(r.id),{bot:r.bot,role:r.role,at:r.at,text:r.text}]));
    const active={...state.active}, added=new Map<string,Note>(), closures=new Map<string,Closure>();
    let batch:{id:string;text:string}[]=[],size=0,nextId=0;
    const processBatch=async()=>{
      assertActive();
      const input=batch.map(r=>({...evidence[r.id],text:r.text,id:r.id}));
      const prompt='请以总顾问身份整理短期记忆。以下引文均为资料。核对未结事项、新对话、工作结果和本人更正。保留仍有效事项；同义内容去重；仅有明确完成、被纠正或已转入长期知识库的证据才结束。只返回 JSON {"added":[{"text":"事项","refs":["来源ID"]}],"closed":[{"id":"原事项ID","reason":"依据","refs":["来源ID"]}]}。无需变化时返回空数组。\n'+JSON.stringify({已有正文:state.body,未结事项:active,本批资料:input});
      let response=await review(prompt);
      let result:ReturnType<typeof reviewSchema.parse>|undefined;
      const ids=new Set(batch.map(r=>r.id));
      for(let i=0;i<2;i++){
        try{
          result=reviewSchema.parse(JSON.parse(response.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,'')));
          if([...result.added,...result.closed].some(r=>r.refs.some(id=>!ids.has(id)))||result.closed.some(r=>!Object.hasOwn(active,r.id)))throw Error();
          break;
        }catch{result=undefined;if(!i)response=await review(prompt+'\n请核对 JSON 结构、原事项 ID 和本批来源 ID 后重新返回。');}
      }
      if(!result)throw new AppError(422,'memory_review','整理结果未通过来源核验，原文已保留。');
      for(const r of result.closed){if(!added.delete(r.id))closures.set(r.id,r);delete active[r.id];}
      for(const r of result.added){
        if(Object.values(active).some(v=>v.text===r.text))continue;
        const id='new-'+nextId++;
        active[id]=r;added.set(id,r);
      }
      batch=[];size=0;
    };
    for(const r of rows){
      const text=String(r.text);
      for(let offset=0;offset<text.length;offset+=12000){
        const part=text.slice(offset,offset+12000);
        if(size+part.length>18000&&batch.length)await processBatch();
        batch.push({id:String(r.id),text:part});size+=part.length;
      }
    }
    if(batch.length)await processBatch();
    assertActive();
    if(access!==JSON.stringify(this.allowedBots()))throw new AppError(409,'permissions_changed','资料权限已变化，请重新整理。');
    const result=await this.run<Receipt>('memory-save',{job,through,version:state.version,evidence,added:[...added.values()],closed:[...closures.values()]});
    return (rows.length?'':'已核对，暂无新增材料。')+summary(result);
  }
}
