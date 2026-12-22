import {it,expect,vi,afterEach} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpportunityBoards,type BoardCollector} from '../src/dashboard/opportunity-boards.js';
const work:string[]=[];
afterEach(()=>{for(const p of work.splice(0))rmSync(p,{force:true,recursive:true});});
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'opportunity-'));work.push(root);
  const data=join(root,'user-data'),folder=join(data,'user','opportunity-board-data');
  mkdirSync(join(root,'config'));writeFileSync(join(root,'config/opportunity-boards.json'),JSON.stringify({
    in:{title:'流入',columns:['净流入占市值','五日涨跌'],url:'https://example.org',rule:'规则甲'},
    out:{title:'流出',columns:['净流出占市值','五日涨跌'],url:'https://example.org',rule:'规则乙'}}));
  let time=new Date('2026-12-04T14:59:00+08:00');
  return {root,data,folder,time:(next:string)=>{time=new Date(next);},make:(collect:BoardCollector)=>new OpportunityBoards({
    root,data,now:()=>time,closedDay:at=>at>=new Date('2026-12-04T15:00:00+08:00')?'2026-12-04':'2026-12-03',collect})};
}
it('GET always uses source definitions and does not copy old release rows or start a job',()=>{
 const f=fixture(),collect=vi.fn();mkdirSync(join(f.root,'featured-data/rankings'),{recursive:true});
 writeFileSync(join(f.root,'featured-data/rankings/in.json'),'{"board":{"rows":[{"name":"旧条目"}]}}');
 const service=f.make(collect),v=service.view();expect(Object.keys(v.snapshot.boards)).toEqual(['in','out']);
 expect(v.snapshot.boards.in).toMatchObject({rule:'规则甲',rows:[]});expect(service.evidence()).toBeNull();
 expect(existsSync(f.folder)).toBe(false);expect(collect).not.toHaveBeenCalled();
});
it('deduplicates manual requests with the schedule, persists partial results, allows manual retries',async()=>{
 const f=fixture();let release!:()=>void;
 const collect=vi.fn(async(folder:string)=>{
   await new Promise<void>(r=>{release=r;});
   writeFileSync(join(folder,'in.json'),JSON.stringify({id:'in',publishedAt:'2026-12-04',board:{asOf:'2026-12-04',rows:[{name:'样本'}],note:'样本依据'}}));
   return {missing:['out']};
 });
 const service=f.make(collect);service.start(true);expect(service.view().status.state).toBe('idle');
 f.time('2026-12-04T16:00:00+08:00');service.start(true);service.start();service.start(true);
 expect(service.view().status.state).toBe('running');await Promise.resolve();expect(collect).toHaveBeenCalledTimes(1);release();await service.idle();
 expect(service.view().status).toMatchObject({state:'partial',lastClose:'2026-12-04'});expect(service.view().snapshot.boards.out?.rows).toEqual([]);
 const fail=vi.fn(async()=>{throw Error('offline');}),again=f.make(fail);
 again.start(true);expect(again.evidence()?.boards.in?.rows).toEqual([{name:'样本'}]);expect(fail).not.toHaveBeenCalled();
 f.time('2026-12-05T16:00:00+08:00');again.start(true);expect(fail).not.toHaveBeenCalled();
 again.start();await again.idle();expect(fail).toHaveBeenCalledTimes(1);
 expect(again.view().snapshot.retained).toEqual(['in']);
 expect(again.view().snapshot.boards.in?.publishedAt).toBe('2026-12-04');expect(again.view().status.state).toBe('error');
});
it('formats new and legacy heat, comment and broker metrics identically for every reader',()=>{
 const f=fixture(),boards=f.make(vi.fn());
 const specs=Object.fromEntries(['global','authors','rating'].map(id=>[id,{title:id,columns:[id==='global'?'热度指数':id,'五日涨跌'],rule:'规则',url:''}]));
 writeFileSync(join(f.root,'config/opportunity-boards.json'),JSON.stringify(specs));mkdirSync(f.folder,{recursive:true});
 const rows:Record<string,unknown[]>={global:[{metric:'4 分'},{metric:'83.8 分',score:83.8},{metric:'0.0',score:0}],
 authors:[{metric:'116贴'},{metric:'0',comments:0}],rating:[{metric:'13家'},{metric:'2',recommendingBrokers:['甲','乙']}]};
 for(const [id,items] of Object.entries(rows))writeFileSync(join(f.folder,id+'.json'),JSON.stringify({id,publishedAt:'2026-12-04',board:{rows:items}}));
 const view=boards.view().snapshot.boards;
 expect(view.global?.columns[0]).toBe('热度指数');
 expect(view.global?.rows.map(r=>r.metric)).toEqual(['4.0','83.8','0.0']);
 expect(view.authors?.rows.map(r=>r.metric)).toEqual(['116','0']);
 expect(view.rating?.rows.map(r=>r.metric)).toEqual(['13','2']);
});
