import {expect,it} from 'vitest';
import {modelPresetGroups,modelPresets} from '../src/components/modelPresets';

it('keeps keyed HTTPS endpoints unique by protocol and address',()=>{
  const keys=modelPresets.map(p=>p.api+':'+p.baseURL);
  expect(new Set(keys).size).toBe(keys.length);
  expect(modelPresets.length).toBeGreaterThan(290);
  for(const endpoint of modelPresets){
    expect(new URL(endpoint.baseURL).protocol).toBe('https:');
    expect(new URL(endpoint.keys).protocol).toBe('https:');
    expect(endpoint.model).toMatch(/^\S+$/);
  }
});

it('ranks the preferred manufacturers first and orders the rest by request share',()=>{
  const manufacturers=modelPresetGroups('').filter(group=>!group.platform);
  expect(manufacturers.slice(0,9).map(group=>group.id)).toEqual([
    'claude','openai','gemini','deepseek','zhipu','qwen','mistral','tencent','nvidia',
  ]);
  const group=modelPresetGroups('MiniMax').find(item=>item.id==='minimax');
  expect(group?.id).toBe('minimax');
  expect(group?.presets.map(p=>new URL(p.baseURL).hostname)).toEqual(expect.arrayContaining([
    'api.minimax.cn','api.minimax.io',
  ]));
});

it('matches upstream endpoints by model ID and retains their declared protocol',()=>{
  const gemini=modelPresetGroups('gemini-4-carbon').find(group=>group.id==='gemini');
  expect(gemini?.presets).toEqual(expect.arrayContaining([
    expect.objectContaining({api:'openai-completions',baseURL:'https://generativelanguage.googleapis.com/v1beta/openai'}),
  ]));
});
