import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import catalog from '../../../config/fund-strategies.json';
import introductions from '../src/components/bot-introductions.json';
import { BotInfoPanel } from '../src/components/BotInfoPanel';
import { jsonResponse, makeBot } from './testUtils';

afterEach(()=>{
  cleanup();
  vi.unstubAllGlobals();
});

it('covers every official Bot with a distinct first-person introduction within the character limit',()=>{
  const ids=['advisor',...catalog.map(entry=>entry.botId)];
  expect(Object.keys(introductions).sort()).toEqual(ids.sort());

  const texts=Object.values(introductions);
  expect(new Set(texts).size).toBe(ids.length);
  for(const text of texts){
    expect(text).toMatch(/^我/);
    expect([...text].length).toBeGreaterThanOrEqual(80);
    expect([...text].length).toBeLessThanOrEqual(100);
  }
});

it('renders the official introduction and keeps the guide fallback for custom Bots',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>jsonResponse({role:'原有的职责说明'})));
  const props={onUpdate:()=>{},onOpenDeliverable:()=>{}};
  const {rerender}=render(<BotInfoPanel key="wave" {...props} bot={makeBot({id:'wave_fund',role:'侧栏职责'})}/>);
  let panel=within(screen.getByRole('region',{name:'Bot资料区'}));
  expect(panel.getByText(introductions.wave_fund)).toBeTruthy();
  expect(panel.queryByText('原有的职责说明')).toBeNull();

  rerender(<BotInfoPanel key="custom" {...props} bot={makeBot({id:'custom_note',role:'自定义职责'})}/>);
  panel=within(screen.getByRole('region',{name:'Bot资料区'}));
  expect(await panel.findByText('原有的职责说明')).toBeTruthy();
});
