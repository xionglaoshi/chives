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
