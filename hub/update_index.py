"""Refresh the CSI 300 price index without access to market accounts."""
import json
from datetime import datetime,timezone,timedelta
from pathlib import Path
from urllib.request import urlopen
from math import isfinite

def refresh(target):
    calendar=Path(__file__).with_name('trade_calendar.json')
    if not calendar.exists():calendar=calendar.parent.parent/'config/trade_calendar.json'
    sessions=json.loads(calendar.read_text())
    now=datetime.now(timezone(timedelta(hours=8)))
    cutoff=(now.date() if now.hour>=16 else now.date()-timedelta(days=1)).isoformat()
    dates=[d for d in sessions if d<=cutoff]
    prices=json.loads(target.read_text()) if target.exists() else {}
    # Overlap past sessions to pick up late corrections. Backfill in dated pages.
    end=dates[-1]
    for _ in range(16):
        url='https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000300,day,,'+end+',640,qfq'
        with urlopen(url,timeout=12) as res:
            rows=json.loads(res.read(2000000))['data']['sh000300']['day']
        if not rows:raise ValueError('empty benchmark')
        for row in rows:
            day,close=row[0],float(row[2])
            if not isfinite(close) or close<=0:raise ValueError('bad index close')
            if day in dates and day<=end:prices[day]=close
        missing=[d for d in dates[-800:] if d not in prices]
        if not missing or missing[-1]>=end:break
        end=missing[-1]
    if not prices or dates[-1] not in prices:raise ValueError('latest close unavailable')
    tmp=target.with_suffix('.tmp')
    tmp.write_text(json.dumps(prices,sort_keys=True))
    tmp.replace(target)
    print('CSI 300',len(prices),max(prices))

if __name__=='__main__':
    refresh(Path('/var/lib/chives-index/000300.json'))
