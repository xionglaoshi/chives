import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {AppError} from '../errors.js';

export type Estimate = {version: number; low: number|null; high: number|null; score: number|null;
  asOf: string; basis: string; invalidation: string; taskId: string; botId: string; measuredAt: string; horizon: number; requestId?: string; valuationId?: string; valuationKind?: '静态参考'|'动态估值'|'依据不足'; modelVersion?: string};
type Entry = {code: string; name: string; addedAt: string; source: 'manual'|'screen'; note: string;
  pending?: string; pendingDate?: string; estimates: Estimate[]};

export const screeningPrompt = '接下来我会通过对话筛选股票。请先用几句话建议我可以从哪些维度筛选，例如近五年平均股息率和分红稳定性、盈利与现金流、估值、行业与主题（如 AI 产业链）、成交活跃度，以及与我当前持仓的行业重合度。请问我这次最看重什么、要筛哪个市场、有哪些必须满足的条件。等我给出条件后再运行筛选，简要列出候选股票、入选理由和关键指标。请让我以「确认加入自选股：证券代码」确认要加入的股票，支持多个代码。确认后调用关注工具，告诉我新增及已在列表中的标的。若筛选条件涉及 Chives 合理估值，使用 published_valuation 读取本机测算，未测算时明确说明，不使用公开操作建议或历史参考值填充。';

export class Watchlist {
  private readonly file: string;
  private directory?: Record<string,string>;
  constructor(private root:string, data:string, private log?:(action:'add'|'remove',code:string,at:Date)=>void) {
    this.file = join(data,'user','portfolio','watchlist.json');
  }
  read(): Entry[] {
    try {
      const data = JSON.parse(readFileSync(this.file,'utf8'));
      if (data.schemaVersion !== 1 || !Array.isArray(data.entries)) throw new Error('invalid');
      return data.entries;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new AppError(409,'watchlist_invalid','自选股文件异常，请先恢复备份。');
    }
  }
  private write(entries: Entry[]) {
    mkdirSync(dirname(this.file),{recursive:true});
    const temp=this.file+'.'+randomUUID();
    writeFileSync(temp,JSON.stringify({schemaVersion:1,entries},null,2)+'\n',{mode:0o600,flag:'wx'});
    renameSync(temp,this.file);
  }
  add(codes: unknown[], source: Entry['source'], now: Date) {
    this.directory ??= JSON.parse(readFileSync(join(this.root,'apps/web/public/holdings-securities.json'),'utf8')) as Record<string,string>;
    const entries=this.read();
    const selected=codes.map(value=>{
      const code=String(value).trim().toUpperCase();
      if (!/^\d{6}\.(SH|SZ|BJ)$/.test(code) || !Object.hasOwn(this.directory!,code)) {
        throw new AppError(400,'security','请选择名录中的沪深北证券。');
      }
      return {code,name:this.directory![code]!};
    });
    const added:string[]=[], existing:string[]=[];
    for (const item of selected) {
      if (entries.some(entry=>entry.code===item.code)) {existing.push(item.code); continue;}
      entries.push({...item,addedAt:now.toISOString(),source,note:'',estimates:[]});
      added.push(item.code);
    }
    if (added.length) {
      this.write(entries);
      for (const code of added) this.log?.('add',code,now);
    }
    return {added,existing};
  }
  remove(code: string, at = new Date()) {
    const current=this.read();
    const next=current.filter(item=>item.code!==code);
    if (next.length===current.length) return;
    this.write(next);
    this.log?.('remove',code,at);
  }
  get(code: string) {
    const entry=this.read().find(item=>item.code===code);
    if (!entry) throw new AppError(404,'watchlist_missing','该证券不在自选股中。');
    return entry;
  }
}
