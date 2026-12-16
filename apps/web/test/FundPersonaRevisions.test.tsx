import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {FundPersonaRevisions} from '../src/components/FundPersonaRevisions';
import {jsonResponse} from './testUtils';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('closes an autonomous proposal without approving a new version',async()=>{
  const sent:unknown[]=[];
  let dismissed=false;
  const reason='检查异常波动后的进场门槛';
  const active={digest:'base',revisions:[]};
  vi.stubGlobal('fetch',vi.fn(async (input,init?:RequestInit)=>{
    if(init?.body){
      sent.push(JSON.parse(String(init.body)));
      dismissed=true;
      return jsonResponse({status:'dismissed',id:'draft'});
    }
    if(String(input).includes('&proposal='))return jsonResponse({id:'draft',reason,
      source:{kind:'settlement-review',from:'2026-12-01',through:'2026-12-09'},package:{persona:'供复核的人格'}});
    return jsonResponse({...active,drafts:dismissed?[]:[{id:'draft',reason}]});
  }));
  const onChange=vi.fn();
  render(<FundPersonaRevisions botId="turtle_fund" persona="原人格" onChange={onChange}/>);
  fireEvent.click(screen.getByRole('button',{name:'拟定人格微调'}));
  fireEvent.click(await screen.findByText('待处理提案'));
  fireEvent.click(screen.getByRole('button',{name:reason}));
  fireEvent.click(await screen.findByRole('button',{name:'关闭提案'}));
  await screen.findByText('提案已关闭');
  expect(screen.queryByText('待处理提案')).toBeNull();
  expect(sent).toEqual([{action:'dismiss',id:'draft'}]);
  expect(onChange).not.toHaveBeenCalled();
});

it('shows the old and proposed persona before submitting an explicit approval',async()=>{
  const onChange=vi.fn();
  const sent:unknown[]=[];
  const fetcher=vi.fn(async(_input,init?:RequestInit)=>{
    if(!init?.body)return jsonResponse({digest:'base-digest',revisions:[]});
    const body=JSON.parse(String(init.body));
    sent.push(body);
    return jsonResponse(body.action==='propose'?
      {id:'draft-1',reason:'更清晰的解释方式',package:{persona:'新人格'}}:{id:'draft-1',digest:'updated'});
  });
  vi.stubGlobal('fetch',fetcher);
  render(<FundPersonaRevisions botId="breakout_fund2" persona="原人格" onChange={onChange}/>);
  fireEvent.click(screen.getByRole('button',{name:'拟定人格微调'}));
  fireEvent.change(await screen.findByLabelText('拟议人格'),{target:{value:'新人格'}});
  fireEvent.change(screen.getByLabelText('修改理由'),{target:{value:'更清晰的解释方式'}});
  fireEvent.click(screen.getByRole('button',{name:'生成提案'}));
  const approval=await screen.findByRole('button',{name:'批准生效'});
  expect(screen.getByText('原人格')).toBeTruthy();
  expect(screen.getByText('新人格')).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(approval);
  await screen.findByText('人格版本已生效');
  expect(onChange).toHaveBeenCalledWith('新人格');
  expect(sent).toEqual([{action:'propose',proposal:{base:'base-digest',reason:'更清晰的解释方式',changes:{persona:'新人格'}}},
    {action:'approve',id:'draft-1'}]);
});

it('requires an eligible replay receipt before sending approval for a future cycle',async()=>{
  const sent:Record<string,unknown>[]=[];
  const strategy={mechanical:{maxHoldingSessions:7}};
  let scheduled=false;
  vi.stubGlobal('fetch',vi.fn(async(_input,init?:RequestInit)=>{
    if(!init?.body)return jsonResponse({digest:'base',revisions:[],strategy,scheduled:scheduled?{id:'draft'}:null});
    const body=JSON.parse(String(init.body));
    sent.push(body);
    if(body.action==='propose')return jsonResponse({id:'draft',reason:'延长持仓窗口',
      package:{persona:'原人格',strategy:body.proposal.changes.strategy}});
    if(body.action==='replay'){
      const run={requestedDays:2,settledDays:2,trades:[],checks:[],observations:[]};
      return jsonResponse({status:'partial',receipt:'receipt',readyForApproval:true,baseline:run,proposal:run});
    }
    scheduled=true;
    return jsonResponse({status:'scheduled',id:'draft'});
  }));
  render(<FundPersonaRevisions botId="breakout_fund" persona="原人格" onChange={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'拟定人格微调'}));
  fireEvent.click(await screen.findByRole('button',{name:'编辑交易规则'}));
  fireEvent.change(screen.getByLabelText('拟议交易规则'),{target:{value:'{"mechanical":{"maxHoldingSessions":8}}'}});
  fireEvent.change(screen.getByLabelText('修改理由'),{target:{value:'延长持仓窗口'}});
  fireEvent.click(screen.getByRole('button',{name:'生成提案'}));
  const approval=await screen.findByRole<HTMLButtonElement>('button',{name:'批准在下个周期生效'});
  expect(approval.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('回放起始日'),{target:{value:'2026-12-09'}});
  fireEvent.change(screen.getByLabelText('回放截止日'),{target:{value:'2026-12-10'}});
  fireEvent.click(screen.getByRole('button',{name:'运行隔离回放'}));
  await screen.findByLabelText('规则对照结果');
  expect(approval.disabled).toBe(false);
  fireEvent.click(approval);
  await screen.findByText('交易规则已批准，等待下一个完整决策周期生效。');
  expect(sent.at(-1)).toEqual({action:'approve-rules',id:'draft',receipt:'receipt'});
});
