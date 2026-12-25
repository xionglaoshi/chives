import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { RuntimeSettingsDto } from '@chives/server/protocol';
import { RuntimeProcesses } from '../src/components/RuntimeProcesses';

const runtime: RuntimeSettingsDto = {
  harness: { name: 'Chives', version: null, connected: true },
  systems: [{ id: 'core', name: 'Chives 核心', process: 'running', description: '旧描述' }],
  engines: [{ engineId:'chives-radar', port: 51034, healthy: true }],
  reasoning: { process: 'running', description: '旧描述' },
  collaboration: { process: 'running', description: '旧描述' },
  bots: [{
    id: 'sector_fund', name: '风向标', process: 'running', emblem: 'wave',
    role: '周末从领先行业选择强势个股。行业或个股相对名次衰退时退出。',
  }],
};

it('shows the same local explanation on hover, focus and click without opening a dialog', () => {
  render(<RuntimeProcesses runtime={runtime} error={null}/>);
  expect(screen.queryByRole('tooltip')).toBeNull();

  const radar = screen.getByRole('button', { name: /Chives 雷达/ });
  fireEvent.pointerOver(radar, { pointerType: 'mouse' });
  expect(screen.getByRole('tooltip').textContent).toContain('实时行情服务');
  expect(screen.getByRole('tooltip').textContent).toContain('51034');
  fireEvent.pointerOut(radar, { pointerType: 'mouse', relatedTarget: document.body });
  expect(screen.queryByRole('tooltip')).toBeNull();

  const reasoning = screen.getByRole('button', { name: /启发式思考引擎/ });
  fireEvent.click(reasoning);
  const copy = screen.getByRole('tooltip');
  expect(copy.textContent).toContain('总顾问用它开展主动服务');
  expect(reasoning.getAttribute('aria-describedby')).toBe(copy.id);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.keyDown(reasoning, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();

  const fund = screen.getByRole('button', { name: /风向标/ });
  fireEvent.focus(fund);
  expect(screen.getByRole('tooltip').textContent).toContain('周末从领先行业选择强势个股');
  expect(screen.getByRole('tooltip').textContent!.length).toBeGreaterThanOrEqual(80);
  fireEvent.click(screen.getByRole('button', { name: /协作引擎/ }));
  expect(screen.getByRole('tooltip').textContent).toContain('跨 Bot 的咨询');
  fireEvent.pointerDown(document.body, { pointerType: 'touch' });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('reports matching inputs without claiming complete coverage',()=>{
  render(<RuntimeProcesses runtime={{...runtime,historyEngine:{installed:true,riskCached:true,distributionsCached:false,through:"2026-12-18",bars:3,books:9,profiles:['标准 0.05% / 1%']}}} error={null}/>);
  fireEvent.click(screen.getByRole('button',{name:/历史撮合引擎/}));
  const detail=screen.getByRole('tooltip').textContent;
  expect(detail).toContain('本机公共索引截至 2026-12-18');
  expect(detail).toContain('3 个五分钟月包');
  expect(detail).toContain('开盘风险包已校验');
  expect(detail).toContain('公共分红包尚无已校验缓存');
  expect(detail).toContain('9 个开盘日期目录');
  expect(detail).toContain('标准 0.05% / 1%');
});
