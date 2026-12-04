import type { ReactElement } from 'react';

import { Logo } from '../brand/Logo';
import './Welcome.css';

export const STARTERS = [
  { title: '点评一份财报', description: '读原文，对比预告和一致预期，给出估值位置' },
  { title: '今天盘面怎么样', description: '指数、行业强弱、涨停梯队和资金流' },
  { title: '帮我找几只候选', description: '按估值、预期修正、资金和板块强度筛选' },
  { title: '每天早上给我发晨报', description: '隔夜外盘、公告和当天日历，开盘前送达' }
] as const;

interface WelcomeCopy {
  title: string;
  subtitle: string;
  starters: ReadonlyArray<{ title: string; description: string }>;
}

const EXPERT_COPY: WelcomeCopy = {
  title: '今天想研究什么？',
  subtitle: '总经理。啥事都可以找他',
  starters: STARTERS
};

/** Bots with their own first-run copy; others fall back to their name and role. */
const COPY_BY_BOT: Record<string, WelcomeCopy> = {
  ceo: EXPERT_COPY
};

function welcomeCopy(botId: string | undefined, botName?: string, botRole?: string): WelcomeCopy {
  const known = botId === undefined ? undefined : COPY_BY_BOT[botId];
  if (known !== undefined) return known;
  if (botId === undefined || botName === undefined) return EXPERT_COPY;
  return { title: `想让${botName}做什么？`, subtitle: botRole ?? '', starters: [] };
}

const BOUNDARIES = [
  '只做 A 股研究，外盘作为参考',
  '不连接真实券商，下单只在模拟盘',
  '所有数据带来源和时间'
] as const;

export interface WelcomeProps {
  onSend: (text: string) => void;
  disabled?: boolean;
  botId?: string;
  botName?: string;
  botRole?: string;
}

/** First-run content above the conversation's persistent composer. */
export function Welcome({onSend, disabled=false, botId, botName, botRole}: WelcomeProps): ReactElement {
  const copy = welcomeCopy(botId, botName, botRole);
  return (
    <div className="welcome">
      <div className="welcome__inner">
        <div className="welcome__hero">
          <Logo size={44} />
          <h1 className="welcome__title">{copy.title}</h1>
          {copy.subtitle === '' ? null : <p className="welcome__subtitle">{copy.subtitle}</p>}
        </div>

        {copy.starters.length === 0 ? null : (
        <div className="welcome__starters">
          {copy.starters.map((starter) => (
            <button
              key={starter.title}
              type="button"
              className="welcome__starter"
              onClick={() => onSend(starter.title)}
              disabled={disabled}
            >
              <span className="welcome__starter-title">{starter.title}</span>
              <span className="welcome__starter-description">{starter.description}</span>
            </button>
          ))}
        </div>
        )}

        <div className="welcome__boundaries">
          {BOUNDARIES.map((boundary) => (
            <span key={boundary}>{boundary}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
