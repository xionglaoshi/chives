// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {EstimateCell,type EstimateRange} from '../src/components/ValuationRange';
import {EstimateHeading} from '../src/components/EstimateHeading';

afterEach(cleanup);
const day='2026-12-04',base={low:null,high:null,score:null};
it('keeps missing, insufficient, pending and failed results distinct for each metric',()=>{
  const renderCell=(estimate:EstimateRange|null)=> <><EstimateCell kind="value" estimate={estimate}/><EstimateCell kind="outlook" estimate={estimate}/></>;
  const {rerender}=render(renderCell(null));
  expect(screen.getAllByText('尚未执行测算')).toHaveLength(2);
  rerender(renderCell({...base,value:{state:'done',day,asOf:day},outlook:{state:'queued',day}}));
  expect(screen.getByText('Chives现有能力无法得出测算结果')).toBeTruthy();expect(screen.getByText('已排队')).toBeTruthy();
  rerender(renderCell({...base,low:20,high:30,score:0,value:{state:'error',day,error:'本期依据不足，保留上次结果。样本太少'}}));
  expect(screen.getByText('中性')).toBeTruthy();expect(screen.getByText('Chives现有能力无法得出测算结果')).toBeTruthy();
  rerender(renderCell({...base,value:{state:'error',day,error:'服务连接失败'},outlook:{state:'working',day}}));
  expect(screen.getByText('测算失败，可重新测算')).toBeTruthy();expect(screen.getByText('测算中…')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
it.each([
  [106.47,159.7,152.35,'现价高于估值中位数 14.48%'], [10,20,12,'现价低于估值中位数 20%'],
  [10,20,10,'现价低于估值中位数 33.33%'], [10,20,20,'现价高于估值中位数 33.33%'],
  [10,20,15,'现价与估值中位数持平'], [10,10,10,'现价与估值中位数持平'],
  [1.1,1.3,1.2,'现价与估值中位数持平'], [10,20,15.0001,'现价高于估值中位数 <0.01%'],
  [10,20,8,'现价低于估值下限 20%'], [10,20,25,'现价高于估值上限 25%'],
  [10,20,null,null], [null,null,15,null], [10,20,0,null],
] as const)('compares the quote with the correct reference (%s–%s, %s)',(low,high,price,text)=>{
  const {container}=render(<EstimateCell kind="value" estimate={{low,high}} price={price}/>);
  expect(container.querySelector('.valuation-range__comparison')?.textContent??null).toBe(text);
});
it('submits only explicitly selected scope, skips pending stocks, and retries failed submissions only',async()=>{
    const measure=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('连接中断')).mockResolvedValueOnce(undefined);
    render(<EstimateHeading kind="outlook" stocks={['甲','乙','丙'].map((name,i)=>({code:String(i),name,pending:i===2}))} measure={measure}/>);
    // jsdom does not implement native dialog methods. Browser tests exercise the real modal.
    const dialog=document.querySelector('dialog')!;
    dialog.showModal=()=>dialog.setAttribute('open','');
    dialog.close=()=>dialog.removeAttribute('open');
    fireEvent.click(screen.getByRole('button',{name:'后市AI预测 AI测算'}));
    expect(measure).not.toHaveBeenCalled();expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('0');
    fireEvent.change(screen.getByRole('combobox'),{target:{value:'all'}});
    fireEvent.click(screen.getByRole('button',{name:'开始测算'}));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'重试失败项'}));
    await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    expect(measure.mock.calls).toEqual([['0','outlook'],['1','outlook'],['1','outlook']]);
});
