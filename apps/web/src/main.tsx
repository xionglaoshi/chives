import {finishMarketLogin} from './components/DataMarket';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './theme/tokens.css';
import './styles/global.css';
import { App } from './index';
import {QuestionnairePage} from './components/InterviewForm';
import { loadAndApplyAppearance } from './theme/appearance';
import { syncBrowserState } from './utils/browserState';

const rootElement = document.getElementById('root');

if (rootElement === null) {
  throw new Error('Root element not found');
}

async function start(): Promise<void> {
  await finishMarketLogin();
  // A slow appearance request must not withhold either conversation input.
  void loadAndApplyAppearance();
  await syncBrowserState();
  createRoot(rootElement as HTMLElement).render(
    <StrictMode>
      {new URLSearchParams(location.search).get('interview')==='1'?<QuestionnairePage/>:<App/>}
    </StrictMode>
  );
}

void start();
