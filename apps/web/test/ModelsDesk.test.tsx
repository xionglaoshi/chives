import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {ModelsDesk} from '../src/components/ModelsDesk';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('tests the key, pulls models and probes the selected model and thinking effort',async()=>{
  const actions:{action:string;key:string;config:{model:string;reasoningEffort?:string}}[]=[];
  vi.stubGlobal('fetch',vi.fn(async(_url:string,options?:RequestInit)=>{
    if(options?.method==='GET')return Response.json([]);
    const body=JSON.parse(String(options?.body));
    actions.push(body);
    return body.action==='discover'?Response.json({models:['deepseek-test']}):Response.json({message:'模型已响应测试请求'});
  }));
  render(<ModelsDesk/>);
  fireEvent.change(screen.getByRole('searchbox',{name:'搜索模型供应商'}),{target:{value:'api.deepseek.com/v1'}});
  fireEvent.click(screen.getByRole('button',{name:/^DeepSeek/}));
  const dialog=within(screen.getByRole('dialog'));
  const action=dialog.getByRole('button',{name:'测试连接'});
  const pull=dialog.getByRole('button',{name:'拉取模型'});
  expect(action.hasAttribute('disabled')).toBe(true);
  fireEvent.change(dialog.getByLabelText('API Key'),{target:{value:'fixture-key'}});
  fireEvent.click(pull);
  await dialog.findByRole('option',{name:'deepseek-test'});
  fireEvent.change(dialog.getByRole('combobox',{name:'选择模型'}),{target:{value:'deepseek-test'}});
  fireEvent.change(dialog.getByRole('combobox',{name:'思考强度'}),{target:{value:'high'}});
  fireEvent.click(action);
  await dialog.findByText('模型已响应测试请求');
  expect(actions.map(item=>item.action)).toEqual(['discover','probe']);
  expect(actions[1]).toMatchObject({key:'fixture-key',config:{model:'deepseek-test',reasoningEffort:'high'}});
});

it('allows an existing Aliyun model to save RAM details without resaving the model',async()=>{
  const entry={id:'ali',baseURL:'https://dashscope.aliyuncs.com/compatible-mode/v1',
    api:'openai-completions',model:'qwen-plus',displayName:'阿里云百炼',active:true,keyConfigured:true};
  let saved=false;
  const fetchMock=vi.fn(async(url:string,options?:RequestInit)=>{
    if(url.endsWith('/models'))return Response.json([entry]);
    if(url.endsWith('/model-accounts'))return Response.json({ali:saved
      ?{kind:'balance',amounts:[{value:'12.34',currency:'CNY'}]}
      :{kind:'unavailable',reason:'ram'}});
    expect(url).toMatch(/\/aliyun-billing$/);
    expect(JSON.parse(String(options?.body))).toEqual({id:'ali',credential:{accessKeyId:'fixture-id',accessKeySecret:'fixture-secret'}});
    saved=true;
    return Response.json({saved:true});
  });
  vi.stubGlobal('fetch',fetchMock);
  render(<ModelsDesk/>);
  fireEvent.click(await screen.findByRole('button',{name:'补充 RAM 信息'}));
  const dialog=within(screen.getByRole('dialog'));
  const save=dialog.getByRole('button',{name:'保存 RAM 信息'});
  expect(save.hasAttribute('disabled')).toBe(true);
  fireEvent.change(dialog.getByLabelText('AccessKey ID'),{target:{value:'fixture-id'}});
  fireEvent.change(dialog.getByLabelText('AccessKey Secret'),{target:{value:'fixture-secret'}});
  fireEvent.click(save);
  await screen.findByText('账户余额12.34元');
});

it.each([false,true])('supports optionally saving RAM when adding Aliyun (%s)',async(withRam)=>{
  const writes:unknown[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    if(options?.method==='GET')return Response.json(url.endsWith('model-accounts')?{}:[]);
    writes.push(JSON.parse(String(options?.body)));
    return Response.json([]);
  }));
  render(<ModelsDesk/>);
  fireEvent.change(screen.getByRole('searchbox',{name:'搜索模型供应商'}),{target:{value:'https://dashscope.aliyuncs.com/compatible-mode/v1'}});
  fireEvent.click(screen.getByRole('button',{name:/阿里云/}));
  const dialog=within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('button',{name:'添加 RAM 信息（可选）'}));
  fireEvent.change(dialog.getByLabelText('API Key'),{target:{value:'fixture-api'}});
  if(withRam){
    fireEvent.change(dialog.getByLabelText('AccessKey ID'),{target:{value:'fixture-id'}});
    fireEvent.change(dialog.getByLabelText('AccessKey Secret'),{target:{value:'fixture-secret'}});
  }
  fireEvent.click(dialog.getByRole('button',{name:'验证并保存'}));
  await screen.findByText('模型配置已更新');
  expect(writes).toHaveLength(1);
  if(withRam)expect(writes[0]).toMatchObject({aliyunBilling:{accessKeyId:'fixture-id',accessKeySecret:'fixture-secret'}});
  else expect(writes[0]).not.toHaveProperty('aliyunBilling');
});
