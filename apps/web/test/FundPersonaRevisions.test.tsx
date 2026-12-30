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
  fireEvent.click(screen.getByRole('button',{name:'修改人格或交易规则'}));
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
  fireEvent.click(screen.getByRole('button',{name:'修改人格或交易规则'}));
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
  fireEvent.click(screen.getByRole('button',{name:'修改人格或交易规则'}));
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

it('edits native fields without losing the other thresholds or historical cases',async()=>{
  const changes:unknown[]=[];
  const strategy={executor:'zhushenglang',nativeParameters:{minimumEntryVolumeRatio:1.5,minimumTrendScore:55}};
  const active={digest:'base',revisions:[],strategy,ruleTemplate:strategy,historyCases:{format:1}};
  vi.stubGlobal('fetch',vi.fn(async(_input,init?:RequestInit)=>{
    if(!init?.body)return jsonResponse(active);
    const body=JSON.parse(String(init.body));
    changes.push(body);
    return jsonResponse({id:'draft',reason:'测试修改',package:{persona:'原文',...body.proposal.changes}});
  }));
  render(<FundPersonaRevisions botId="test_fund" persona="原文" onChange={vi.fn()}/>);
  fireEvent.click(screen.getByText('修改人格或交易规则'));
  fireEvent.click(await screen.findByText('编辑交易规则'));
  const score=screen.getByRole('spinbutton',{name:'主升浪入场最低趋势评分'}) as HTMLInputElement;
  expect(score.value).toBe('55');
  for(const invalid of ['101','0.5','']){
    fireEvent.change(score,{target:{value:invalid}});
    expect(score.checkValidity()).toBe(false);
  }
  fireEvent.change(score,{target:{value:'62'}});
  const editor=screen.getByLabelText('拟议交易规则') as HTMLTextAreaElement;
  expect(JSON.parse(editor.value).nativeParameters.minimumTrendScore).toBe(62);
  fireEvent.change(editor,{target:{value:editor.value.replace('1.5','1.75')}});
  expect((screen.getByRole('spinbutton',{name:'主升浪入场当日最低五日量比'}) as HTMLInputElement).value).toBe('1.75');
  fireEvent.change(screen.getByLabelText('修改理由'),{target:{value:'测试修改'}});
  expect(changes).toEqual([]);
  fireEvent.click(screen.getByText('生成提案'));
  await screen.findByText('拟议交易规则',{selector:'dt'});
  expect(changes).toEqual([{action:'propose',proposal:{base:'base',reason:'测试修改',changes:{
    strategy:{executor:'zhushenglang',nativeParameters:{minimumEntryVolumeRatio:1.75,minimumTrendScore:62}},
    historyCases:{format:1}}}}]);
});

it('edits independent windows and preserves signals, cases and the draft revision',async()=>{
  const {trendPackage}=await import('../src/components/trendPackage');
  const pkg=trendPackage('逐浪者',17,8,26,'abc12345');
  const active={digest:'base',revisions:[],strategy:pkg.strategy,ruleCases:pkg.ruleCases};
  vi.stubGlobal('fetch',vi.fn(async()=>jsonResponse(active)));
  render(<FundPersonaRevisions botId={pkg.id} persona="原文" onChange={vi.fn()}/>);
  fireEvent.click(screen.getByText('修改人格或交易规则'));
  fireEvent.click(await screen.findByText('编辑交易规则'));
  const editor=screen.getByLabelText('拟议交易规则') as HTMLTextAreaElement;
  const input=screen.getByLabelText('前期最高价窗口（prior）') as HTMLInputElement;
  const edit=(value:string)=>fireEvent.change(input,{target:{value}});
  edit('253');
  expect(input.checkValidity()).toBe(false);
  edit('21');
  expect(JSON.parse(editor.value).mechanical.version).toBe('v2');
  edit('17');
  expect(JSON.parse(editor.value).mechanical.version).toBe('v1');
  edit('21');
  fireEvent.change(screen.getByLabelText('最长持仓'),{target:{value:'24'}});
  fireEvent.change(screen.getByLabelText('候选排序'),{target:{value:'ascending'}});
  const expected=structuredClone(pkg.strategy.mechanical);
  expected.metrics.prior.sessions=21;
  expected.maxHoldingSessions=24;
  expected.version='v2';
  expected.rank.order='ascending';
  expect(JSON.parse(editor.value)).toEqual({mechanical:expected,ruleCases:pkg.ruleCases});
});

it('shows only changed windows and settings before approval',async()=>{
  const {MechanicalChanges}=await import('../src/components/MechanicalFields');
  const {trendPackage}=await import('../src/components/trendPackage');
  const before=trendPackage('逐浪者',17,8,26,'abc12345').strategy.mechanical;
  const after=structuredClone(before);
  after.metrics.prior.sessions=21;
  after.maxHoldingSessions=24;
  after.rank.order='ascending';
  render(<dl><MechanicalChanges before={before} after={after}/></dl>);
  expect(screen.getByText(/前期最高价窗口.*17 日 → 21 日/)).toBeTruthy();
  expect(screen.getByText(/最长持仓.*26 日 → 24 日/)).toBeTruthy();
  expect(screen.getByText(/候选排序.*从高到低.*从低到高/)).toBeTruthy();
  expect(screen.queryByText(/成交量比值窗口/)).toBeNull();
});

it('blocks unbalanced votes and preserves component rules while tuning',async()=>{
  const {trendPackage}=await import('../src/components/trendPackage');
  const pkg=trendPackage('逐浪者',17,8,26,'abc12345');
  const components=['快','慢'].map((label,i)=>({label,id:'c'+i,weight:50,cadence:'daily',rule:pkg.strategy.mechanical}));
  const composite={version:'v1',components,buy:{mode:'weighted',points:70,matches:2},sell:{mode:'confirmation',primary:'c0',matches:1},veto:[]};
  const fetcher=vi.fn(async()=>jsonResponse({digest:'base',revisions:[],strategy:{composite},ruleCases:pkg.ruleCases}));
  vi.stubGlobal('fetch',fetcher);
  render(<FundPersonaRevisions botId={pkg.id} persona="原文" onChange={vi.fn()}/>);
  fireEvent.click(screen.getByText('修改人格或交易规则'));
  fireEvent.click(await screen.findByText('编辑交易规则'));
  const edit=(key:string,value:string)=>fireEvent.change(screen.getByLabelText(key),{target:{value}});
  edit('快权重','55');
  edit('修改理由','测试组合策略');
  fireEvent.click(screen.getByText('生成提案'));
  expect(await screen.findByText('组成规则权重合计必须是100')).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(1);
  edit('慢权重','45');
  edit('卖出主规则','c1');
  fireEvent.click(screen.getByLabelText('慢可单独触发退出'));
  const data=JSON.parse((screen.getByLabelText('拟议交易规则') as HTMLTextAreaElement).value);
  expect(data.composite).toEqual({...composite,version:'v2',components:components.map((c,i)=>({...c,weight:i?45:55})),sell:{...composite.sell,primary:'c1'},veto:['c1']});
  expect(data.ruleCases).toEqual(pkg.ruleCases);
});
