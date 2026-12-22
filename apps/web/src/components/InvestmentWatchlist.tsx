import {useState} from 'react';
import {Holdings} from './Holdings';
import {Watchlist} from './Watchlist';
import type {AskExpert} from './askExpert';
import './InvestmentWatchlist.css';

export function InvestmentWatchlist({onAskExpert,onConversation}: {
  onAskExpert: AskExpert;
  onConversation: () => void;
}) {
  const [holdingCodes,setHoldingCodes] = useState<string[]>([]);
  return <div className="investment-watchlist">
    <div className="investment-watchlist__content">
      <header className="investment-watchlist__header">
        <div><h1>自选股</h1><p>持仓自动纳入自选股</p></div>
        <button type="button" onClick={()=>document.getElementById('other-watchlist')?.scrollIntoView()}>
          跳到其他自选股 ↓
        </button>
      </header>
      <Holdings onAskExpert={onAskExpert} onPositionsChange={setHoldingCodes} />
      <Watchlist onConversation={onConversation} holdingCodes={holdingCodes} />
    </div>
  </div>;
}
