"""Point-in-time W17 overlay. Only completed monthly snapshots with a matching report."""
from collections import defaultdict
from datetime import date
import json, re, sqlite3
import numpy as np
import pandas as pd

def read_table(path):
    import duckdb
    with duckdb.connect(config={"threads":2}) as db:
        return db.execute("select * from read_parquet(?)",[str(path)]).fetchdf()

from fund_statements import archive_records

def screen(root,days,frame,items,admitted,live=False):
    d=days[-1]; di={s:i for i,s in enumerate(days)}; t=di[d]
    rf=root/'research-factors'
    bm=read_table(rf/'benchmark-closes.parquet')
    bm['date']=bm.date.astype(str).str[:10]
    b=bm[bm.symbol=='sh000300'].set_index('date').close.reindex(days[-260:])
    if live and len(b)==260 and b.isna().any() and 0<b.isna().sum()<31:
        from urllib.request import urlopen
        start=days[-32]
        url=f'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000300,day,{start},{d},35,qfq'
        with urlopen(url,timeout=4) as reply:
            bars=json.load(reply)['data']['sh000300']['day']
        supplement={r[0]:float(r[2]) for r in bars if start<=r[0]<=d and float(r[2])>0}
        overlaps=[s for s in supplement if s in b.index and pd.notna(b[s])]
        if overlaps and all(abs(supplement[s]-b[s])<.02 for s in overlaps):
            b=b.fillna(pd.Series(supplement))
    if len(b)<260 or not np.isfinite(b).all():raise ValueError('沪深300未覆盖信号日及前259个交易日')
    x=frame.assign(px=frame.close*frame.adj_factor).pivot(index='date',columns='code',values='px').reindex(days[-135:])
    a=x.rolling(20).mean(); z=x.rolling(60).mean()
    mask=z.notna()&a.notna()
    if mask.iloc[-1].sum()<500:raise ValueError('市场宽度不足')
    u=(x>a).where(mask).mean(axis=1);v=(x>z).where(mask).mean(axis=1)
    med=x.div(x.shift(20)).median(axis=1)-1
    regime=2;dr=up=0;paused={}
    for i in range(-16,0):
        p=b.iloc[i]; r5,r10,r20=[p/b.iloc[i-n]-1 for n in (5,10,20)]
        m10,m20,m60=[b.iloc[260+i-n+1:261+i].mean() for n in (10,20,60)]
        stress=sum([p<m60,u.iloc[i]<.4,r20<-.025,v.iloc[i]<.38,med.iloc[i]<-.04])
        rebound=p>m10 and r5>0 and u.iloc[i]>=.5
        dr=dr+1 if stress>=3 else 0;up=up+1 if rebound or stress<=1 else 0
        if (p<.91*b.iloc[201+i:261+i].max() and u.iloc[i]<.3) or (r20<-.06 and v.iloc[i]<.35) or (r5<-.045 and u.iloc[i]<.23):regime=0
        elif (dr>=2 and not rebound) or (regime<2 and up<2):regime=1
        else:regime=3 if p>max(m20,m60) and v.iloc[i]>.50 and r10>.01 else 2
        w=b.iloc[31+i:261+i]
        cold=p<.92*w.max() and w.mean()<b.iloc[11+i:241+i].mean()
        paused[days[i]]=regime<2 or cold
    reports=defaultdict(dict)
    with sqlite3.connect((rf/'notice-archive.sqlite').as_uri()+'?mode=ro',uri=True) as db:
        for code,dt,uid,title in db.execute("select * from notices where disclosed>=? and disclosed<? and title like '%报告%' order by disclosed",(days[-75],d)):
            m=re.search(r'(20\d\d)年(年?度|半年度|第?[一三]季度?|[13]季度?)报告(?:（全文）)?$',title.replace(' ','').strip())
            if not m or re.search('取消|更正|修订|英文',title):continue
            y,q=m.groups();period=y+'-'+('06-30' if '半' in q else '03-31' if re.search('[一1]',q) else '09-30' if re.search('[三3]',q) else '12-31')
            reports[code].setdefault(period,dt)
    ev=read_table(rf/'earnings-events.parquet')
    ev['disclosed']=ev.disclosed.astype(str).str[:10]
    ev=ev[(ev.event_type=='forecast')&(ev.disclosed<d)&(ev.disclosed>=days[-62])&ev.indicator.str.startswith('归属',na=False)]
    bad=ev[(ev.forecast_value<0)|((ev.prior_value>0)&(ev.forecast_value<.8*ev.prior_value))].groupby('code').disclosed.max().to_dict()
    vals=defaultdict(list)
    files=sorted((root/'fund-lab/financial').glob('20*/valuation/manifest.json'))
    files=[f for f in files if 0<t-di.get(f.parents[1].name,-1000)<=798]
    if not files or t-di[files[-1].parents[1].name]>26:raise ValueError('月末估值档案过期')
    for f in files:
        k=di[f.parents[1].name]
        for row in archive_records(f.parent,json.loads(f.read_text())):
            c=row['SECUCODE'];pe=row['PE_TTM'] or 0;cap=row['TOTAL_MARKET_CAP'] or 0;spot=row['CLOSE_PRICE'] or 0
            if c in reports and row['TRADE_DATE'][:10]==days[k] and 0<pe<150 and cap>0 and spot>0:
                vals[c].append((k,pe,cap,cap/pe,spot))
    for row,allowed in zip(items,admitted,strict=True):
        c=row['code'];e=row['evidence'];mm=e['mechanicalMetrics'];h=vals[c]
        row['events']=[];row.pop('entryChecks',None);row.pop('exitChecks',None)
        mm.update(regime=regime,cold=int(cold),w17_ready=1)
        if c not in x:continue
        px=x[c];mm['ma60']=float(z[c].iloc[-1]) if np.isfinite(z[c].iloc[-1]) else None
        if bad.get(c,'')>=days[-2]:row['events']=['策略退出'];continue
        for j in range(len(h)-1,0,-1):
            k,pe,cap,profit,spot=h[j];k0,_,cap0,p0,spot0=h[j-1];i=k+1
            if t-i>50:break
            if k-k0>26 or profit<1e8 or not 1.03<=profit/p0<=4 or abs(cap/cap0*spot0/spot-1)>.04:continue
            ds=[dt for period,dt in reports[c].items() if days[k0]<dt<=days[k] and 0<(date.fromisoformat(dt)-date.fromisoformat(period)).days<=135]
            if not ds or bad.get(c,'')>=days[k]:continue
            hist=[w for w in h[:j+1] if w[0]>=i-756]
            old=[w[3] for w in hist if 220<=k-w[0]<=268];half=[w[3] for w in hist if 100<=k-w[0]<=145]
            if len(hist)<12 or not old or not half:continue
            yy=profit/np.median(old)-1;hy=profit/np.median(half)-1
            base=px[days[i]];room=min(65,np.median([w[1] for w in hist]))/pe*px[days[k]]/base-1
            if not (yy>=.5 and hy>=.1 and room>=.5 and base<=1.02*px[days[i-20]]):continue
            e.update(target=float(base*(1+min(1.5,room))),knownAt=max(ds),score=float(min(1,room)+.8*min(.8,yy)+min(.4,profit/p0-1)+.1*min(.5,hy)))
            mm.update(growth=float(yy),room=float(room),event_day=int(days[i].replace('-','')))
            # Observations are not orders. Keep operands even without a complete breakout.
            mm.update(event_base=float(base),event_age=int(t-i),initial20=float(base/px[days[i-20]]-1),
                      profit=float(profit),prior_profit=float(np.median(old)),half_profit=float(np.median(half)),
                      half_growth=float(hy),current20=float(a.at[d,c]),prior_close=float(px[days[-2]]),
                      previous5=float(max(px[days[n]] for n in range(t-5,t))),
                      relative10=float(px[d]/px[days[t-10]]-b[d]/b[days[t-10]]))
            for key in ('initial20','current20','prior_close','previous5','relative10'):
                if not np.isfinite(mm[key]):
                    mm[key]=None
            row['events']=['观察']
            if not allowed:
                row['events']=[]
                break
            trigger=None
            for n in range(i+1,min(i+41,t+1)):
                dsig=days[n]; price=px[dsig]
                if (price<=base*1.08 and price>a.at[dsig,c] and price>px[days[n-1]]
                    and price>=max(px[days[k]] for k in range(n-5,n))
                    and price/px[days[n-10]]>=b[dsig]/b[days[n-10]]):
                    trigger=n
                    break
            mm["trigger_age"]=-1 if trigger is None else int(t-trigger)
            if trigger is None:break
            mm["trigger_paused"]=int(paused.get(days[trigger],False))
            if trigger==t and paused[d]:
                mm["blockedBreakout"]=1
            retry=0<t-trigger<=10 and paused.get(days[trigger],False)
            if (not paused[d] and (trigger==t or retry) and px[d]<=base*1.10
                and (t-i<=15 or px[d]>max(px.iloc[-2],a.at[d,c]))):
                row['events'].append('可买入')
            break
