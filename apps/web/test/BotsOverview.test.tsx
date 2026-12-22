import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { BotsOverview } from '../src/components/BotsOverview';
import { makeBot } from './testUtils';

const bots = [
  makeBot({
    id: 'expert',
    name: '投资专家',
    role: '默认入口',
    skills: ['idea-generation', 'morning-note', 'portfolio-diagnosis', 'watch-briefing'],
    mcp: ['cn_data', 'cn_extra', 'paper_broker'],
    canDelegateTo: ['data-prep', 'research'],
    status: 'working',
    pendingApprovals: 1,
    modelDisplayName: 'deepseek-v4.1-flash',
    workspacePath: '/Users/analyst/Chives/bots/expert/workspace',
    memoryCount: 8,
    memoryUpdatedAt: '2026-11-16T10:00:00.000Z'
  }),
  makeBot({
    id: 'data-prep',
    name: '数据员',
    role: '批量取数',
    background: true,
    avatar: { emblem: 'bars', tone: 'ink' },
    skills: [],
    mcp: ['cn_data'],
    status: 'idle',
    workspacePath: '/Users/analyst/Chives/bots/data-prep/workspace',
    memoryCount: 0
  })
];

describe('BotsOverview', () => {
  it('renders statistics and the required card fields', () => {
    render(
      <BotsOverview
        bots={bots}
        loading={false}
        error={null}
        onRetry={() => {}}
        onOpenConversation={() => {}}
        onOpenProfile={() => {}}
      />
    );

    const stats = screen.getByRole('group',{name:'Bot 在岗概览'});
    expect(stats.textContent).toContain('共 2 位');
    expect(stats.textContent).toContain('2 位在岗');
    expect(screen.getByRole('heading',{name:'投资专家'})).toBeTruthy();
    expect(screen.getByText('默认入口')).toBeTruthy();
    expect(screen.getByRole('link',{name:'投资专家的现有任务'}).getAttribute('href')).toContain('bot=expert');
  });

  it('opens Bot data and the selected Bot persona', async () => {
    const onOpenConversation = vi.fn();
    const onOpenProfile = vi.fn();
    render(
      <BotsOverview
        bots={bots}
        loading={false}
        error={null}
        onRetry={() => {}}
        onOpenConversation={onOpenConversation}
        onOpenProfile={onOpenProfile}
      />
    );

    fireEvent.click(screen.getAllByRole('button',{name:'Bot 数据'})[0]!);
    expect(onOpenProfile).toHaveBeenCalledWith('expert','data');
    const fetchPersona = vi.spyOn(globalThis,'fetch').mockResolvedValue(
      Response.json({persona:'# 岗位设定',revision:'fixture',modified:false}),
    );
    try {
      fireEvent.click(screen.getAllByRole('button',{name:'个性设定'})[0]!);
      expect(screen.getByText('投资专家 · 个性设定')).toBeTruthy();
      expect(await screen.findByDisplayValue('# 岗位设定')).toBeTruthy();
      expect(fetchPersona).toHaveBeenCalledWith('/api/settings/desk/bot-persona?botId=expert',expect.anything());
    } finally {
      fetchPersona.mockRestore();
    }
  });

  it('weakens background bot cards', () => {
    const { container } = render(
      <BotsOverview
        bots={bots}
        loading={false}
        error={null}
        onRetry={() => {}}
        onOpenConversation={() => {}}
        onOpenProfile={() => {}}
      />
    );
    expect(container.querySelectorAll('.bots-overview__card--background')).toHaveLength(1);
  });
});
