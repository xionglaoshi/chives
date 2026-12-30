"""CHIVES v1. Pure calculations and a durable queue for settled public ledgers."""
from bisect import bisect_right
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
import math
import statistics
import time
import traceback
from pathlib import Path
from contextlib import closing

VERSION = 'CHIVES-1.3'
ZONE = timezone(timedelta(hours=8))
SCHEMA = """
CREATE TABLE IF NOT EXISTS rating_exposure(uid TEXT,bot TEXT,day TEXT,weight REAL,PRIMARY KEY(uid,bot,day));
CREATE TABLE IF NOT EXISTS rating_jobs(uid TEXT,bot TEXT,full INTEGER,PRIMARY KEY(uid,bot));
CREATE TABLE IF NOT EXISTS rating_current(uid TEXT,bot TEXT,revision INTEGER,body TEXT,PRIMARY KEY(uid,bot));
CREATE TABLE IF NOT EXISTS rating_history(uid TEXT,bot TEXT,day TEXT,version TEXT,body TEXT,PRIMARY KEY(uid,bot,day,version));
CREATE TABLE IF NOT EXISTS rating_meta(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS rating_social(month TEXT PRIMARY KEY,f REAL,k REAL);
"""

def score(x):
    return float(Decimal(str(round(max(0,min(5,x)),12))).quantize(Decimal('0.1'),rounding=ROUND_HALF_UP))

def percentile(rows,p):
    a=sorted(rows)
    i=(len(a)-1)*p
    return a[int(i)]+(a[math.ceil(i)]-a[int(i)])*(i-int(i))

def record_exposure(c,key,state):
    valuation=state.get('valuation') or {}
    if valuation.get('phase')!='settled':return
    equity=state.get('equity')
    value=(state.get('metrics') or {}).get('marketValue')
    if equity and equity>0 and value is not None and 0<=value<=equity:
        c.execute("INSERT OR REPLACE INTO rating_exposure VALUES(?,?,?,?)",(*key,valuation['day'],100*value/equity))

def backfill(c):
    if c.execute("SELECT 1 FROM rating_meta WHERE key='exposure'").fetchone():return
    with c:
        c.execute("BEGIN IMMEDIATE")
        for uid,bot,raw in c.execute("""SELECT uid,bot,payload FROM events
              WHERE json_extract(payload,'$.valuation.phase')='settled' ORDER BY cursor"""):
            record_exposure(c,(uid,bot),json.loads(raw))
        c.execute("INSERT OR REPLACE INTO rating_meta VALUES('exposure','1')")

def performance(points,benchmark,days,idx,asof,exposure=None,replay_through=None):
    series={x['date']:x['equity'] for x in points if x['date']<=asof and x['date'] in idx
            and x['equity'] is not None and x['equity']>=0}
    dates=sorted(series)
    end=dates[-1] if dates else asof
    cutoff=date.fromisoformat(end)
    try: start=cutoff.replace(year=cutoff.year-3)
    except ValueError: start=cutoff.replace(year=cutoff.year-3,day=28)
    target=bisect_right(days,end)-bisect_right(days,start.isoformat())
    scores=dict(C=None,H=score(5*len(dates)/target) if target else None,I=None,V=None,E=None)
    stats=dict(first=dates[0] if dates else None,last=dates[-1] if dates else None,
               days=len(dates),target=target,months=0,downDays=0,matched=0)
    if replay_through:
        # Split the same eligible closes we score. The handoff belongs to replay once.
        stats.update(replayThrough=replay_through,replayDays=bisect_right(dates,replay_through))
    if len(dates)<2:return scores,stats
    weights=[]
    returns=[]
    market=[]
    monthly=defaultdict(list)
    for day in dates:
        k=idx[day]
        if not k:continue
        prev=days[k-1]
        if not series.get(prev):continue
        r=100*(series[day]/series[prev]-1)
        if not math.isfinite(r) or abs(r)>1e100:continue
        monthly[day[:7]].append((day,r))
        if benchmark.get(day) and benchmark.get(prev):
            if exposure and day in exposure and benchmark[day]<benchmark[prev]:
                weights.append(exposure[day])
            returns.append(r)
            market.append(100*(benchmark[day]/benchmark[prev]-1))
    stats['matched']=len(returns)
    # Require all sessions of each month, including the previous closing base.
    full=[]
    for month,rows in monthly.items():
        lo,hi=idx[rows[0][0]],idx[rows[-1][0]]
        if (lo and days[lo-1][:7]!=month and hi+1<len(days) and
                days[hi+1][:7]!=month and hi-lo+1==len(rows)):
            full.append(rows)
    stats['months']=len(full)
    if full:
        positive=sum(series[m[-1][0]]>series[days[idx[m[0][0]]-1]] for m in full)
        stats['positive']=positive
        peaks={}
        for window in (5,20):
            maxima=[]
            for rows in full:
                values=[]
                for d,_ in rows:
                    i=idx[d]
                    if i>=window and all(series.get(x) for x in days[i-window:i]):
                        values.append(100*(series[d]/series[days[i-window]]-1))
                if values:maxima.append(max(values))
            if maxima:peaks[window]=percentile(maxima,.9)
        if len(peaks)==2:
            stats.update(p5=peaks[5],p20=peaks[20])
            scores['V']=score(.6*min(5,max(0,peaks[5]/2))+.4*min(5,max(0,peaks[20]/4)))
        if len(returns)>=2 and all(benchmark.get(d) and benchmark.get(days[idx[d]-1]) for m in full for d,_ in m):
            sigma=statistics.pstdev(returns)
            mu=statistics.mean(returns)
            jump=percentile([abs(r-mu) for r in returns],.95)
            vol=statistics.pstdev(market)
            tolerance=max(.5,vol)
            stats.update(sigma=sigma,vol=vol,jump=jump)
            scores['C']=score(3*tolerance/(tolerance+sigma+.25*jump)+2*positive/len(full))
    down=[(x,y) for x,y in zip(returns,market) if y<0]
    if down:
        x,y=map(statistics.mean,zip(*down))
        stats.update(downDays=len(down),botDown=x,indexDown=y,weightDays=len(weights),
                     downWeight=statistics.mean(weights) if weights else None)
        scores['E']=score(5-2.5*x/y)
    common=[d for d in dates if benchmark.get(d) and series[d]>0]
    if common and common[0]!=end and benchmark.get(end):
        first=common[0]
        years=365.25/(cutoff-date.fromisoformat(first)).days
        try:
            bot=100*((series[end]/series[first])**years-1)
            index=100*((benchmark[end]/benchmark[first])**years-1)
            if math.isfinite(bot-index):
                stats.update(base=first,annual=bot,indexAnnual=index,edge=bot-index)
                scores['I']=score(3+(bot-index)/(10 if bot<index else 50))
        except OverflowError:pass
    return scores,stats

def influence(f,k,limits):
    return score(sum(w*min(1,math.log1p(n)/math.log1p(limit))
                     for w,n,limit in zip((2,3),(f,k),limits)))

def enqueue(c,key,full=1):
    c.execute("""INSERT INTO rating_jobs VALUES(?,?,?) ON CONFLICT(uid,bot)
                 DO UPDATE SET full=max(full,excluded.full)""",(*key,full))

def parent(c,key):
    row=c.execute("SELECT json_extract(summary,'$.parent.uid'),json_extract(summary,'$.parent.bot') FROM bots WHERE uid=? AND bot=?",key).fetchone()
    if row and row[0]:enqueue(c,tuple(row),0)

def social(c,key):
    f=c.execute("SELECT count(*) FROM portal_follows WHERE uid=? AND bot=? AND viewer<>uid",key).fetchone()[0]
    k=c.execute("""SELECT count(DISTINCT uid) FROM bots WHERE json_extract(summary,'$.parent.uid')=?
                   AND json_extract(summary,'$.parent.bot')=? AND uid<>?""",(*key,key[0])).fetchone()[0]
    return f,k

def prepare(c,month,revision):
    with c:
        limits=c.execute("SELECT f,k FROM rating_social WHERE month=?",(month,)).fetchone()
        if not limits:
            samples=[social(c,tuple(row)) for row in c.execute('SELECT uid,bot FROM bots')]
            limits=[max(minimum,percentile([s[i] for s in samples],.99)) if samples else minimum
                    for i,minimum in enumerate((100,20))]
            c.execute("INSERT INTO rating_social VALUES(?,?,?)",(month,*limits))
        prior=c.execute("SELECT value FROM rating_meta WHERE key='source'").fetchone()
        if not prior or prior[0]!=revision or not c.execute("SELECT 1 FROM rating_meta WHERE key='month' AND value=?",(month,)).fetchone():
            c.execute("INSERT OR REPLACE INTO rating_jobs SELECT uid,bot,1 FROM bots")
            c.executemany("INSERT OR REPLACE INTO rating_meta VALUES(?,?)",[('source',revision),('month',month)])
    return tuple(limits)

def drain(c,benchmark,days,idx,revision,limits,now):
    jobs=c.execute("""SELECT j.uid,j.bot,j.full,b.cursor,b.seq,b.state,b.summary,r.body
        FROM rating_jobs j LEFT JOIN bots b USING(uid,bot) LEFT JOIN rating_current r USING(uid,bot)
        ORDER BY j.rowid LIMIT 32""").fetchall()
    for uid,bot,full,cursor,seq,state,summary,old in jobs:
        key=(uid,bot)
        if state and (full or not old):
            data=json.loads(state)
            valuation=data.get('valuation') or {}
            last=now.date()
            if now.hour<15:last-=timedelta(days=1)
            unsettled=valuation.get('day') if valuation.get('phase')=='live' else None
            if unsettled in idx:
                last=min(last,date.fromisoformat(unsettled)-timedelta(days=1))
            exposure=dict(c.execute('SELECT day,weight FROM rating_exposure WHERE uid=? AND bot=?',key))
            scores,stats=performance(data['curve'],benchmark,days,idx,last.isoformat(),
                                     exposure,replay_through=data.get('replayThrough'))
            if unsettled in idx and unsettled<=now.date().isoformat():
                stats['unsettledDay']=unsettled
            report=dict(version=VERSION,ledger=seq,strategy=json.loads(summary)['version'],
                        benchmark=revision,source='中证全指全收益 H00985 · 中证指数',scores=scores,stats=stats)
        elif state:report=json.loads(old)
        with c:
            c.execute('BEGIN IMMEDIATE')
            if not c.execute("SELECT 1 FROM rating_jobs WHERE uid=? AND bot=? AND full=?",(*key,full)).fetchone():continue
            current=c.execute('SELECT cursor FROM bots WHERE uid=? AND bot=?',key).fetchone()
            if (current[0] if current else None)!=cursor:continue
            c.execute("DELETE FROM rating_jobs WHERE uid=? AND bot=?",key)
            if not current:continue
            f,k=social(c,key)
            report['scores']['S']=influence(f,k,limits)
            report['stats'].update(follows=f,clones=k,limits=limits)
            report['generated']=now.isoformat(timespec='seconds')
            raw=json.dumps(report,ensure_ascii=False,allow_nan=False,separators=(',',':'))
            c.execute('INSERT OR REPLACE INTO rating_current VALUES(?,?,?,?)',(*key,cursor,raw))
            c.execute('INSERT OR REPLACE INTO rating_history VALUES(?,?,?,?,?)',(*key,now.date().isoformat(),VERSION,raw))
    return len(jobs)

def worker(market,days,idx,path):
    stamp=None
    benchmark={}
    while True:
        try:
            with closing(market.open()) as c:
                backfill(c)
                now=datetime.now(ZONE)
                mark=path.stat().st_mtime_ns if path.is_file() else 0
                if mark!=stamp:
                    data=json.loads(path.read_text()) if mark else {}
                    if mark and data.get('code')!='H00985':
                        raise ValueError('incorrect total return benchmark')
                    benchmark=data.get('closes',{})
                    token=hashlib.sha256(json.dumps(benchmark,sort_keys=True).encode()).hexdigest()[:16]
                    stamp=mark
                revision=VERSION+'-'+token
                limits=prepare(c,now.strftime('%Y-%m'),revision)
                while drain(c,benchmark,days,idx,revision,limits,datetime.now(ZONE))==32:
                    time.sleep(.01)
        except Exception:
            traceback.print_exc()
        time.sleep(5)
