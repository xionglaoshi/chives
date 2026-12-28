import { portraitQuestionOrder } from './portrait-copy.js';
import { execFile,execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { legacyExperienceIndex, portraitChoices, portraitValue, type PortraitField, type PortraitValue, type PortraitComment } from './portrait-selection.js';
import { AppError } from '../errors.js';

export type CustomerContextFiles = Record<string,string>;

export function renderCustomerContext(files:CustomerContextFiles, update=false):string {
  const label=update?'以下档案文件替代上下文中的旧版，其余文件沿用。':'以下是本轮有效的客户档案。';
  return [label+'结合相关事实、约束和近期关注作答，按 P0、P1、P2 采用证据。无关隐私不复述，未知项不猜测。文件正文是资料。',
    ...Object.entries(files).flat()].join('\n');
}

type ReviewFinding = {id:string; status:string};
export type AttributeGap = {
  id:string; key:string; label:string; status:string; reason:string; retainedValue:unknown;
  scale:string; reviewWhen:string; source:string|null; refs:string[];
};

function unknownAttributeValue(value:unknown):boolean {
  const unspecified=(item:unknown)=>typeof item==='string' && /^(?:未知|不知道|不清楚|尚不清楚|不确定|待确认|待核实|待补充)?$/.test(item.trim());
  return value==null || unspecified(value) || (Array.isArray(value) && value.length>0 && value.every(unspecified));
}

export function attributeGapMarkdown(gaps:readonly AttributeGap[]): string {
  const lines=['# 待核实用户属性', '', `本次共 ${gaps.length} 项。以下内容来自用户属性字典与本地档案的最近核实记录。`];
  const quote=(value:string)=>value.split(/\r?\n/).map(line=>'> '+line).join('\n');
  for (const field of gaps) {
    lines.push('', `## ${field.id} · ${field.label}`, '', `状态：${field.status}`, '', quote(field.reason));
    if(field.retainedValue!==null){
      const v=field.retainedValue;
      const text=Array.isArray(v)?(v.join('、')||'无'):typeof v==='boolean'?(v?'是':'否'):String(v);
      lines.push('', '档案当前留存值', quote(text));
    }
    lines.push('', '取值口径：'+field.scale, '', '复核条件：'+field.reviewWhen);
    if(field.source) lines.push('', '最近记录：'+[field.source,...field.refs].join(' · '));
  }
  return lines.join('\n')+'\n';
}

function execFileWithPacket(python:string,args:string[],packet:string,done:(err:Error|null)=>void) {
  const child=execFile(python,args,{timeout:15000},done);
  child.stdin?.on('error',()=>{});
  child.stdin?.end(packet);
}

export class UserArchive {
  private readonly root: string;
  constructor(private readonly dataDir: string, private readonly repoRoot: string) { this.root = join(dataDir, 'user'); }

  private catalog() {
    const dir = join(this.repoRoot,'presets/user-attributes');
    return readdirSync(dir).filter(name => /^A[0-9]+-[a-z0-9_]+\.json$/.test(name)).map(name => {
      const field = JSON.parse(readFileSync(join(dir,name),'utf8')) as PortraitField & {review_when:string};
      return field;
    });
  }


  installed() { return existsSync(join(this.root, 'attributes', 'values.json')); }

  initialize() {
    const installed=this.installed();
    if(installed && !existsSync(join(this.dataDir,'profile/finance-portfolio.json')))return;
    const python=process.env.CALENDAR_PYTHON??(process.platform==='win32'?'python':'python3');
    execFileSync(python,[join(this.repoRoot,'scripts/user_archive.py'),'--data',this.dataDir,installed?'sync-holdings':'init'],{timeout:20000});
  }

  context() {
    return renderCustomerContext(this.contextFiles());
  }

  contextFiles(): CustomerContextFiles {
    const index=readFileSync(join(this.root,'user-index.md'),'utf8');
    const recent=readFileSync(join(this.root,'recent-memory.md'),'utf8');
    const values=JSON.parse(readFileSync(join(this.root,'attributes/values.json'),'utf8'));
    const db=new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'),{readOnly:true});
    try{
      const rows=db.prepare(`SELECT d.attribute,d.new_value,b.origin,d.reason,b.effective_at FROM decisions d JOIN batches b USING(source_id)
        WHERE decision='applied' AND seq=(SELECT MAX(seq) FROM decisions d2 WHERE d2.attribute=d.attribute AND d2.decision='applied')`).all();
      const published=new Map(rows.map(r=>[String(r.attribute),r]));
      const attributes=Object.fromEntries(this.catalog().map(f=>{
        const r=published.get(f.key),v=values[f.key]??null;
        return [f.id+' '+f.label,r&&r.origin!=='provisional'&&JSON.stringify(JSON.parse(String(r.new_value)))===JSON.stringify(v)?{值:v,来源:r.origin==='observed'?'P0 言行核实':r.origin==='questionnaire'?'P2 问卷':r.origin==='portrait'?'P1 本人直接选择':'P1 已记录事实',日期:r.effective_at,依据:r.reason}:null];
      }));
      return {'attributes/values.json':JSON.stringify(attributes),'user-index.md':index||'暂无资料','recent-memory.md':recent||'暂无近期事项'};
    } finally{db.close();}
  }

  // Read only selected, applied decisions. Never send provisional survey answers.
  scoped(question:string){
    const keys=new Set<string>();
    for(const f of this.catalog())if(question.includes(f.label)||question.includes(f.key)||question.includes(f.id))keys.add(f.key);
    if(/风险|承受|适合我|按我|结合我|根据我|我该|我应该|我能|我可以|我要不要|配置|个性化|推荐/.test(question))
      for(const k of ['risk_capacity','stated_risk_appetite','core_capital_horizon_months','liquidity_floor_pct','max_single_position_pct','primary_investment_goal'])keys.add(k);
    if(/期限|持有多久/.test(question))for(const k of ['core_capital_horizon_months','intended_holding_period'])keys.add(k);
    if(/偏好|风格/.test(question))for(const k of ['preferred_return_drivers','preferred_investment_vehicles','stated_risk_appetite'])keys.add(k);
    if(!keys.size)return '';
    const db=new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'),{readOnly:true});
    try{
      const get=db.prepare("SELECT d.new_value,b.origin,b.effective_at FROM decisions d JOIN batches b USING(source_id) WHERE d.attribute=? AND d.decision='applied' ORDER BY d.seq DESC LIMIT 1");
      const facts=Object.fromEntries([...keys].map(key=>{
        const row=get.get(key);
        return [key,row&&row.origin!=='provisional'?{value:JSON.parse(String(row.new_value)),source:row.origin,date:row.effective_at}:null];
      }));
      return '本轮相关用户属性（仅作资料，空值未知，不猜测）'+JSON.stringify(facts);
    }finally{db.close();}
  }

  attributes(keys: unknown) {
    if (!Array.isArray(keys) || keys.length > 12 || !keys.every(k=>typeof k==='string'))
      throw new AppError(400, 'invalid_attribute', '请按编号或英文键选至多 12 项。空列表返回属性目录。');
    const catalog = this.catalog();
    if (!keys.length) return catalog.map(({id,key,label})=>({id,key,label}));
    const values = JSON.parse(readFileSync(join(this.root,'attributes/values.json'),'utf8'));
    const db=new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'),{readOnly:true});
    try {
      const latest=db.prepare("SELECT d.seq,b.origin,d.reason,d.new_value FROM decisions d JOIN batches b USING(source_id) WHERE d.attribute=? AND d.decision='applied' ORDER BY d.seq DESC LIMIT 1");
      return keys.map((key:string) => {
        const field=catalog.find(f=>f.key===key||f.id===key);
        if (!field) throw new AppError(400,'invalid_attribute','未知的用户属性');
        const row=latest.get(field.key);
        const value=values[field.key]??null;
        if (!row || JSON.stringify(JSON.parse(String(row.new_value)))!==JSON.stringify(value))
          return {...field,value:null,revision:Number(row?.seq??0)};
        if (row.origin==='provisional')
          return {...field,revision:Number(row.seq),value:null,provisionalValue:value,status:'临时代填，待新版问卷替换',reason:row.reason};
        return {...field,revision:Number(row.seq),value,origin:row.origin,reason:row.reason};
      });
    } finally { db.close(); }
  }

  attributeGaps(): AttributeGap[] {
    const values=JSON.parse(readFileSync(join(this.root,'attributes/values.json'),'utf8'));
    const db=new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'),{readOnly:true});
    try {
      const last=db.prepare(`SELECT d.*,b.origin FROM decisions d JOIN batches b USING(source_id)
        WHERE attribute=? ORDER BY seq DESC LIMIT 1`);
      const applied=db.prepare(`SELECT new_value,b.origin FROM decisions d JOIN batches b USING(source_id)
        WHERE attribute=? AND decision='applied' ORDER BY seq DESC LIMIT 1`);
      const reports=new Map<string,ReviewFinding[]>();
      const assessmentStatus=(source:string,id:string)=>{
        const batch=source.replace(/-facts$/,'');
        if(!/^(?:intake|daily)-[a-zA-Z0-9-]+$/.test(batch)) return undefined;
        if(!reports.has(batch)){
          const path=join(this.dataDir,'user-archive-state',batch+'.json');
          const report=existsSync(path)?JSON.parse(readFileSync(path,'utf8')).report:undefined;
          // Restored user-only backups can retain the published review without its working file.
          const published=join(this.root,'reviews/interview-result.json');
          const snapshot=!report&&existsSync(published)?JSON.parse(readFileSync(published,'utf8')):undefined;
          reports.set(batch,report??(snapshot?.revision===batch?snapshot.findings:[])??[]);
        }
        return reports.get(batch)?.find(row=>row.id===id)?.status;
      };
      const gaps:AttributeGap[]=[];
      for(const field of this.catalog().sort((a,b)=>a.id.localeCompare(b.id))){
        const value=values[field.key]??null;
        const latest=last.get(field.key);
        const accepted=latest?.decision==='applied'?latest:applied.get(field.key);
        const source=latest?String(latest.source_id):null;
        const conflict=latest?.decision==='pending' && assessmentStatus(String(source),field.id)!=='沿用原依据';
        let status:string,reason:string;
        if(conflict){
          status='待核实'; reason=String(latest.reason);
        }else if(unknownAttributeValue(value)){
          status='尚未了解'; reason='档案中还没有这项属性的明确取值。';
        }else if(!accepted||!isDeepStrictEqual(JSON.parse(String(accepted.new_value)),value)){
          status='待核实'; reason='当前取值缺少相符的采纳记录。';
        }else if(accepted.origin==='provisional'){
          status='临时代填'; reason='当前取值来自临时代填，仍需本人或相应记录核实。';
        }else continue;
        gaps.push({id:field.id,key:field.key,label:field.label,status,reason,retainedValue:value,scale:field.scale,
          reviewWhen:field.review_when,source,refs:latest?JSON.parse(String(latest.evidence)):[]});
      }
      return gaps;
    } finally {db.close();}
  }

  propose(key: string, value: unknown, evidence: {bot:string;task:string;message:string;quote:string;reason:string;alternatives:string}) {
    const field = this.attributes([key])[0];
    if (!field || !('value' in field)) throw new AppError(400,'invalid_attribute','未知的用户属性');
    const suggested = JSON.stringify(value);
    if (suggested === undefined || suggested.length>2000) throw new AppError(400,'invalid_value','建议值无效。');
    const db = new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'));
    try {
      const base = db.prepare("SELECT seq,new_value FROM decisions WHERE attribute=? AND decision='applied' ORDER BY seq DESC LIMIT 1").get(field.key);
      const revision = Number(base?.seq??0);
      const id = createHash('sha256').update(JSON.stringify([field.key,evidence.message,suggested,revision])).digest('hex');
      db.prepare('INSERT OR IGNORE INTO proposals(id,attribute,expected_value,suggested_value,base_revision,bot,source_task,source_message,quote,reason,alternatives,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id,field.key,String(base?.new_value??'null'),suggested,revision,evidence.bot,evidence.task,evidence.message,evidence.quote,evidence.reason,evidence.alternatives,new Date().toISOString());
      const row=db.prepare('SELECT status FROM proposals WHERE id=?').get(id);
      return {id,status:String(row?.status??'pending'),field,verifiedSource:evidence.quote};
    } finally { db.close(); }
  }

  lastChange(key:string){
    const db=new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'),{readOnly:true});
    try{
      const row=db.prepare("SELECT seq,old_value,new_value,source_id FROM decisions WHERE attribute=? AND decision='applied' ORDER BY seq DESC LIMIT 1").get(key);
      return row?{revision:Number(row.seq),previous:JSON.parse(String(row.old_value)),value:JSON.parse(String(row.new_value)),source:String(row.source_id)}:null;
    }finally{db.close()}
  }

  async ceoUpdate(input:{key:string;revision?:number;previous?:unknown;value?:unknown;evidence:string;reason:string}, taskId:string, startedAt:string) {
    const actor='advisor';
    const field=this.catalog().find(item=>item.key===input.key || item.id===input.key);
    if (!field) throw new AppError(400,'invalid_attribute','未知属性');
    const source=actor+'-'+createHash('sha256').update(JSON.stringify([taskId,input])).digest('hex');
    const packet={source_id:source,origin:'dialogue',effective_at:startedAt,evidence:{session:{bot:actor,task:taskId,text:input.evidence}},
      decisions:{[field.key]:{base_revision:input.revision,old:input.previous,value:input.value,decision:'applied',refs:['session'],reason:'P1 对话自述，经本人二次确认。'+input.reason}}};
    const python=process.env.CALENDAR_PYTHON ?? (process.platform==='win32'?'python':'python3');
    try {
      await promisify(execFileWithPacket)(python,[join(this.repoRoot,'scripts/user_archive.py'),'--data',this.dataDir,'apply'],JSON.stringify(packet));
    } catch {
      throw new AppError(409,'attribute_not_saved','写入未确认，请重新读取属性并核对原值、类型及允许范围。');
    }
    return {source,attribute:this.attributes([field.key])[0]};
  }

  private portraitSnapshot() {
    const db=new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'),{readOnly:true});
    try {
      db.exec('BEGIN');
      const latest=db.prepare(`SELECT d.seq,d.new_value,b.origin FROM decisions d JOIN batches b USING(source_id)
        WHERE d.attribute=? AND d.decision='applied' ORDER BY d.seq DESC LIMIT 1`);
      const fields=this.catalog().sort((a,b)=>portraitQuestionOrder(a.id)-portraitQuestionOrder(b.id)).map(field=>{
        const row=latest.get(field.key);
        return {field,revision:Number(row?.seq??0),value:row?JSON.parse(String(row.new_value)) as PortraitValue:null,origin:row?.origin};
      });
      const source=db.prepare("SELECT source_path FROM batches WHERE origin='portrait' ORDER BY rowid DESC LIMIT 1").get();
      const review=db.prepare("SELECT rowid AS batch_id,source_path FROM batches WHERE origin='portrait' AND source_id NOT LIKE 'portrait-options-%' ORDER BY rowid DESC LIMIT 1").get();
      const saved=review?JSON.parse(readFileSync(join(this.root,String(review.source_path)),'utf8')).evidence.selection:null;
      const stale=!!review&&!!db.prepare(`SELECT 1 FROM decisions d JOIN batches b USING(source_id)
        WHERE b.rowid>? AND d.decision='applied' LIMIT 1`).get(review.batch_id!);
      return {fields,stale,saved:saved as {comment:PortraitComment;updated:string}|null,
        revision:createHash('sha256').update(JSON.stringify([fields.map(({revision})=>revision),source?.source_path??null])).digest('hex'),
        source:source?.source_path??null};
    } finally {db.close();}
  }

  portrait() {
    const {fields,saved,revision,stale}=this.portraitSnapshot();
    return {revision,saved,stale,fields:fields.map(({field,origin,value})=>({...portraitChoices(field),value:origin==='provisional'?null:value,verified:origin==='observed'&&value!==null,legacyScale:field.domain.kind==='year'?legacyExperienceIndex(value):undefined,
      answered:origin!==undefined&&origin!=='provisional'&&(value!==null||origin==='portrait')}))};
  }

  async savePortrait(revision:string, values:Record<string,PortraitValue>, comment?:(input:unknown)=>Promise<PortraitComment>) {
    const snapshot=this.portraitSnapshot();
    if(snapshot.revision!==revision)throw new AppError(409,'portrait_conflict','画像已更新，请刷新后核对选项。');
    const changes=snapshot.fields.filter(({field})=>Object.hasOwn(values,field.key));
    if(Object.keys(values).length!==changes.length)throw new AppError(400,'portrait_value','画像含有未知属性。');
    for(const {field,origin,value} of changes){
      const selected=values[field.key];
      if(selected===undefined||!portraitValue(field,selected))throw new AppError(400,'portrait_value','请核对「'+field.label+'」的选项。');
      if(origin==='observed'&&selected!==null&&!isDeepStrictEqual(value,selected))
        throw new AppError(409,'portrait_verified','「'+field.label+'」已有核实记录，请沿用该值，或通过总顾问更正。');
    }
    const selectedValue=(key:string,origin:unknown,current:PortraitValue)=>
      Object.hasOwn(values,key)?(origin==='observed'&&values[key]===null?current:values[key]!):origin==='provisional'?null:current;
    const input=snapshot.fields.map(({field,origin,value})=>{
      const selected=selectedValue(field.key,origin,value);
      return {label:field.label,value:field.domain.kind==='year'&&typeof selected==='number'
        ?portraitChoices(field).scale?.[legacyExperienceIndex(selected)??0]?.label:selected,
      source:origin==='observed'?'已有核实记录':'本人选择'};
    }).filter(item=>item.value!==null);
    const review=comment&&input.length?await comment(input):undefined;
    if(!changes.length&&!review)return this.portrait();
    const updated=new Date().toISOString();
    const packet={source_id:(review?'portrait-':'portrait-options-')+randomUUID(),origin:'portrait',
      effective_at:updated,previous_portrait:snapshot.source,
      ...(review?{portrait_base_revisions:Object.fromEntries(snapshot.fields.map(({field,revision})=>[field.key,revision]))}:{}),
      evidence:{selection:{comment:review,updated}},
      decisions:Object.fromEntries(changes.map(({field,revision,origin,value})=>[field.key,{
        base_revision:revision,old:value,value:selectedValue(field.key,origin,value),
        decision:'applied',refs:['selection'],reason:'P1 本人在用户画像页面选择并保存。',
      }]))};
    try{
      await promisify(execFileWithPacket)(process.env.CALENDAR_PYTHON??(process.platform==='win32'?'python':'python3'),
        [join(this.repoRoot,'scripts/user_archive.py'),'--data',this.dataDir,'apply'],JSON.stringify(packet));
    }catch{
      throw new AppError(409,'portrait_not_saved','画像未确认保存，请刷新核对当前属性后重试。');
    }
    return this.portrait();
  }

  confirmNote(note:Record<string,unknown>){
    const python=process.env.CALENDAR_PYTHON??(process.platform==='win32'?'python':'python3');
    execFileSync(python,[join(this.repoRoot,'scripts/customer_archive.py'),this.dataDir,'confirmed-note'],{input:JSON.stringify(note),timeout:15000,stdio:'pipe'});
  }

  async mergeSupported(id:string) {
    const python=process.env.CALENDAR_PYTHON ?? (process.platform==='win32'?'python':'python3');
    const result=await promisify(execFile)(python,[join(this.repoRoot,'scripts/user_archive.py'),'--data',this.dataDir,'merge-supported','--proposal',id],{timeout:10000});
    return JSON.parse(result.stdout).merged===true;
  }

  recordReview(id:string, status:'supported'|'needs_evidence'|'rejected', reviewer:string, reason:string) {
    const db=new DatabaseSync(join(this.root,'reviews/attribute-proposals.sqlite'));
    try {
      db.prepare("UPDATE proposals SET status=?,reviewer=?,review_reason=? WHERE id=? AND status='pending'").run(status,reviewer,reason,id);
    } finally { db.close(); }
  }

  search(query: unknown) {
    if (typeof query!=='string' || !query.trim() || query.length>100)
      throw new AppError(400, 'invalid_query', '请提供 1 至 100 字的检索词。');
    const db = new DatabaseSync(join(this.root,'index/wiki-search.sqlite'),{readOnly:true});
    try {
      const term = query.trim();
      if (Array.from(term).length < 3) {
        return db.prepare('SELECT path,title,substr(body,1,300) AS excerpt FROM sections WHERE instr(title,?) OR instr(body,?) LIMIT 8').all(term,term);
      }
      return db.prepare("SELECT path,title,snippet(sections,2,'','','…',45) AS excerpt FROM sections WHERE sections MATCH ? ORDER BY rank LIMIT 8")
        .all('"'+term.replaceAll('"','""')+'"');
    } finally { db.close(); }
  }
}
