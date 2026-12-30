import {fireEvent,render,screen,within} from '@testing-library/react';
import {expect,it,vi} from 'vitest';
import {RaceReport} from '../src/components/RaceReport';

const dates=['2025-04-01','2025-04-02','2025-04-03','2025-04-07','2025-04-08','2025-04-09'];
const first={uid:'a',bot:'same',name:'甲选手',version:'one',model:'m',received:'2025-04-09',holdings:2,researching:3,fills:4,
 return5:.05,return5Rank:1,hits:1,hitsRank:1};
const second={...first,uid:'b',name:'乙选手',version:'two',return5:-.02,return5Rank:2,hits:0,hitsRank:2};
const insufficient={...first,uid:'c',return5:null,hits:null,return5Rank:undefined,hitsRank:undefined};
const base={dates,offline:false,cursor:20,inspect:vi.fn(),restore:['same@a','same@b']};
it('compares one server snapshot, not the current sort order or a private ledger',()=>{
 const rendered=render(<RaceReport {...base} bots={[first,second]}/>);
 expect(screen.getByText(/高 7 个百分点，命中多 1 只/,{selector:'p'})).toBeTruthy();
 rendered.rerender(<RaceReport {...base} bots={[second,first]} offline/>);
 const controls=screen.getAllByRole('combobox');
 expect((controls[0] as HTMLSelectElement).value).toBe('same@a');
 expect((within(controls[1]!).getAllByRole('option')[1] as HTMLOptionElement).disabled).toBe(true);
 const text=rendered.container.querySelector('pre')!.textContent!;
 expect(text).toContain('离线缓存');
 expect(text).toContain('same@a');
 expect(text).toContain('same@b');
 expect(text).toContain('0 只');
 fireEvent.click(screen.getByText('查看乙方详情'));
 expect(base.inspect).toHaveBeenCalledWith(second,['same@a','same@b']);
});
it('distinguishes missing observations from zero and suppresses a false comparison',()=>{
 const missing={...insufficient};
 Reflect.deleteProperty(missing,'return5Rank');
 Reflect.deleteProperty(missing,'hitsRank');
 render(<RaceReport {...base} bots={[first,missing]} dates={dates.slice(1)}/>);
 expect(screen.getByText('样本不足')).toBeTruthy();
 expect(screen.getByText('待核')).toBeTruthy();
 expect(screen.getByText(/没有双方均可核对/,{selector:'p'})).toBeTruthy();
 expect(screen.getByText(/已有 5 个收盘点/,{selector:'p'})).toBeTruthy();
});

it('shows missing close dates and independent hit eligibility in the table and shared report',()=>{
 const a={...insufficient,uid:'a',rankingIssue:'missing',missingCloses:[dates[1]!,dates[3]!]};
 const b={...second,hits:null,rankingIssue:'hits'};
 const {container}=render(<RaceReport {...base} bots={[a,b]}/>);
 for(const selector of ['table','pre']){
   const value=container.querySelector(selector)!.textContent;
   expect(value).toContain('2025-04-02、2025-04-07');
   expect(value).toContain('收益榜仍计分');
   expect(value).toContain('-2.0000%');
 }
});
