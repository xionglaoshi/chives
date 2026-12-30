import {finishModelLogin} from './components/modelLogin';
import {finishMarketLogin} from './components/DataMarket';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './theme/tokens.css';
import './styles/global.css';
import { App } from './App';
import './styles/market.css';
import './styles/shell.css';
import './styles/conversation.css';
import './styles/workspace.css';
import {appPath} from './appPath';
import { loadAndApplyAppearance } from './theme/appearance';
import { syncBrowserState } from './utils/browserState';

const rootElement = document.getElementById('root');

if (rootElement === null) {
  throw new Error('Root element not found');
}

async function start(): Promise<void> {
  const query=new URLSearchParams(location.search);
  if(query.get('interview')==='1'){
    location.replace(appPath(query.get('from')==='workspace'?'/#/workspace/portrait':'/#/settings?tab=risk'));
    return;
  }
  await Promise.all([finishMarketLogin(),finishModelLogin()]);
  // A slow appearance request must not withhold either conversation input.
  void loadAndApplyAppearance();
  await syncBrowserState();
  createRoot(rootElement as HTMLElement).render(
    <StrictMode>
      <App/>
    </StrictMode>
  );
}

void start();
