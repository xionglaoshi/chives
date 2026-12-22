import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {UserArchive,attributeGapMarkdown} from '../src/settings/user-archive.js';

it('lists unknown, temporary and disputed values until a later decision resolves them',()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-gaps-'));
  const repo=fileURLToPath(new URL('../../../',import.meta.url));
  try{
    const archive=new UserArchive(dir,repo);
    archive.initialize();
    expect(archive.attributeGaps()).toHaveLength(37);
    const valuesPath=join(dir,'user/attributes/values.json');
    const values=JSON.parse(readFileSync(valuesPath,'utf8'));
    const byId=new Map(archive.attributes([]).map(field=>[field.id,field.key]));
    const db=new DatabaseSync(join(dir,'user/reviews/attribute-proposals.sqlite'));
    try{
      const batch=db.prepare('INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?)');
      const decision=db.prepare('INSERT INTO decisions(source_id, attribute, definition_version, old_value, new_value, decision, evidence, reason) VALUES (?, ?, 1, ?, ?, ?, ?, ?)');
      const add=(source:string,id:string,value:unknown,kind:string)=>{
        const key=byId.get(id)!;
        decision.run(source,key,JSON.stringify(values[key]),JSON.stringify(value),kind,'["Q1"]','核实原因');
        if(kind==='applied') values[key]=value;
      };
      batch.run('history','sources/history.json','old','2026-01-01','2026-01-01','dialogue');
      add('history','A09',false,'applied');
      add('history','A10',true,'applied');
      add('history','A29','未知','applied');
      batch.run('temporary','sources/temporary.json','temp','2026-01-01','2026-01-01','provisional');
      add('temporary','A11',false,'applied');
      batch.run('intake-current','sources/intake-current.json','new','2026-02-01','2026-02-01','questionnaire');
      add('intake-current','A09',null,'pending');add('intake-current','A10',null,'pending');
      const state=join(dir,'user-archive-state');
      mkdirSync(state,{recursive:true});
      writeFileSync(join(state,'intake-current.json'),JSON.stringify({report:[
        {id:'A09',status:'沿用原依据'},{id:'A10',status:'待核实'}
      ]}));
      writeFileSync(valuesPath,JSON.stringify(values));
      const gaps=archive.attributeGaps();
      expect(gaps).toHaveLength(36);
      expect(gaps.some(f=>f.id==='A09')).toBe(false);
      expect(gaps.find(f=>f.id==='A29')?.status).toBe('尚未了解');
      expect(gaps.find(f=>f.id==='A11')).toMatchObject({status:'临时代填',retainedValue:false});
      expect(gaps.find(f=>f.id==='A10')).toMatchObject({status:'待核实',retainedValue:true,refs:['Q1']});
      expect(attributeGapMarkdown(gaps).match(/^## A\d+/gm)).toHaveLength(gaps.length);
      batch.run('confirmed','sources/confirmed.json','ok','2026-03-01','2026-03-01','dialogue');
      add('confirmed','A10',true,'applied');
      expect(archive.attributeGaps().some(f=>f.id==='A10')).toBe(false);
    }finally{db.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('publishes direct selections and commentary together and rejects stale or failed saves',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-portrait-'));
  const repo=fileURLToPath(new URL('../../../',import.meta.url));
  try {
    const archive=new UserArchive(dir,repo);
    archive.initialize();
    const before=archive.portrait();
    expect(before.fields).toHaveLength(37);
    expect(before.fields.slice(0,5).map(field=>field.id)).toEqual(['A09','A10','A11','A12','A08']);
    expect(new Set(before.fields.map(field=>field.question)).size).toBe(37);
    expect(before.fields.every(field=>field.question.includes('您'))).toBe(true);
    expect(before.fields.find(field=>field.id==='A17')?.scale?.[0]).toEqual({value:0,label:'我不允许在这个组合里持有单只股票。'});
    const stops=(id:string)=>before.fields.find(field=>field.id===id)?.scale?.map(option=>option.value);
    for(const id of ['A09','A10','A11','A12'])expect(stops(id)).toEqual([false,true]);
    expect(stops('A30')).toEqual(['每周或更少','仅收盘后','不固定','盘中仅固定窗口','盘中可持续跟进']);
    expect(stops('A22')).toEqual(['净取出','大致持平','无固定规律','净投入']);
    for(const id of ['A17','A18','A35'])expect(stops(id)).toEqual([0,10,20,30,40,50,60,70,80,90,100]);
    expect(stops('A26')).toEqual(['1个月以内','超过1至6个月','超过6至24个月','超过24至60个月','超过60个月']);
    expect(stops('A27')?.at(0)).toBe(0);
    expect(stops('A27')?.at(-1)).toBe(100);
    expect(stops('A33')).toEqual(['减','维持','混合','加']);
    expect(stops('A34')).toEqual(['一次','混合','分批']);
    for(const field of before.fields){
      const numeric=field.scale?.map(option=>option.value).filter(value=>typeof value==='number');
      if(numeric)expect(numeric).toEqual([...numeric].sort((left,right)=>left-right));
    }
    expect(before.fields.every(field=>!field.answered)).toBe(true);
    const values=Object.fromEntries(before.fields.map(field=>[field.key,null]));
    const choices={...values,financial_statement_skill:4,first_live_equity_year:'20年以上',has_traded_a_shares:false,preferred_return_drivers:['股息现金','估值修复']};
    await expect(archive.savePortrait(before.revision,choices,async()=>{throw Error('模型暂时不可用');})).rejects.toThrow('模型暂时不可用');
    expect(archive.portrait()).toEqual(before);
    const comment={style:'重视现金回报。',analogy:'以长期持有方法作比较。'};
    const saved=await archive.savePortrait(before.revision,choices,async()=>comment);
    expect(saved.saved?.comment).toEqual(comment);
    expect(saved.fields.every(field=>field.answered)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir,'user/attributes/values.json'),'utf8'))).toEqual(choices);
    expect(archive.context()).toContain('P1 本人直接选择');
    await expect(archive.savePortrait(before.revision,choices,async()=>comment)).rejects.toThrow('画像已更新');
    const reopened=new UserArchive(dir,repo);
    expect(reopened.portrait()).toEqual(saved);
    await reopened.savePortrait(saved.revision,choices,async()=>comment);
    expect(reopened.portrait().fields.every(field=>field.answered)).toBe(true);
  } finally {rmSync(dir,{recursive:true,force:true});}
});


it('persists each selection without a model and reviews just the answered items',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives-partial-portrait-'));
  const repo=fileURLToPath(new URL('../../../',import.meta.url));
  try{
    const archive=new UserArchive(dir,repo);
    archive.initialize();
    const first=await archive.savePortrait(archive.portrait().revision,{has_traded_a_shares:true});
    expect(first.saved).toBeNull();
    expect(first.fields.filter(field=>field.answered).map(field=>field.value)).toEqual([true]);
    expect(new UserArchive(dir,repo).portrait()).toEqual(first);
    await expect(archive.savePortrait(first.revision,{},async()=>{throw Error('模型暂不可用');})).rejects.toThrow('模型暂不可用');
    expect(archive.portrait()).toEqual(first);
    const comment={style:'有 A 股实盘经历。',analogy:'人物类比依据不足。'};
    const reviewed=await archive.savePortrait(first.revision,{},async input=>{
      expect(input).toEqual([{label:'是否买过 A 股',value:true,source:'本人选择'}]);
      return comment;
    });
    const withHistory=await archive.savePortrait(reviewed.revision,{intended_holding_period:'超过250日'});
    expect(withHistory.fields.find(field=>field.id==='A26')?.value).toBe('超过250日');
    const second=await archive.savePortrait(withHistory.revision,{has_traded_us_stocks:false,intended_holding_period:'超过24至60个月'});
    expect(second.saved?.comment).toEqual(comment);
    expect(reviewed.stale).toBe(false);
    expect(new UserArchive(dir,repo).portrait().stale).toBe(true);
    const refreshed=await archive.savePortrait(second.revision,{},async()=>comment);
    expect(refreshed.stale).toBe(false);
    expect(second.fields.filter(field=>field.answered).map(field=>field.value)).toEqual([true,false,'超过24至60个月']);
    expect(JSON.parse(readFileSync(join(dir,'user/attributes/values.json'),'utf8'))).toMatchObject({
      has_traded_a_shares:true,has_traded_us_stocks:false,has_traded_hk_stocks:null,
    });
  }finally{rmSync(dir,{recursive:true,force:true});}
});
