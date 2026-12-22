"""Daily price returns measured between completed exchange sessions."""
import math
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo('Asia/Shanghai')


def mainland_closed(day, at=None):
    now = (at or datetime.now(timezone.utc)).astimezone(SHANGHAI)
    return day < now.date() or day == now.date() and now.hour >= 15


def daily_returns(points, source):
    """Keep the six-session window intact, including gaps explicitly reported by a feed."""
    if len(points) < 6 or any(a[0]>=b[0] for a,b in zip(points,points[1:])):
        raise ValueError('缺少连续有序的收盘价')
    def price(i):
        value = float(points[i][1])
        if not math.isfinite(value) or value <= 0:
            raise ValueError('无有效收盘价')
        return value
    for i in range(-6,0):
        price(i)
    last, base = price(-1), price(-6)
    result = dict(r5=round(100*(last/base-1),2), priceDate=points[-1][0].isoformat(),
                  priceBaseDate=points[-6][0].isoformat(),priceClose=last,priceBaseClose=base,priceSource=source)
    if len(points)>30 and points[-31][1] is not None and float(points[-31][1])>0:
        result['r30']=round(100*(last/price(-31)-1),2)
    return result


def chart_sessions(chart, at=None):
    meta=chart['meta'];zone=ZoneInfo(meta['exchangeTimezoneName'])
    now=(at or datetime.now(timezone.utc)).astimezone(zone)
    regular=(meta.get('currentTradingPeriod') or {}).get('regular') or {}
    end=datetime.fromtimestamp(regular['end'],zone) if regular.get('end') else None
    bars=chart['indicators']['quote'][0]
    adjusted=chart['indicators'].get('adjclose')
    closes=adjusted[0]['adjclose'] if adjusted else bars['close']
    result=[]
    for ts,close,volume in zip(chart['timestamp'],closes,bars['volume'],strict=True):
        day=datetime.fromtimestamp(ts,zone).date()
        if day < now.date() or day == now.date() and end and end.date()==day and now>=end:
            result.append((day,close,volume))
    return result
