"""Read-only comparison against the Mac's archived 2026 daily evidence."""
from pathlib import Path
import math
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from idea_signals import run


def check(db):
    codes = ['000004.SZ', '600228.SH', '000001.SZ']
    rule = dict(metrics=dict(price=dict(kind='close'), line=dict(kind='prior_high', sessions=20),
                             ratio=dict(kind='volume_ratio', sessions=5)),
                base=[dict(left='price', op='gt', right='line')],
                filter=[dict(left='ratio', op='gte', right=1.5)])
    def scan(end):
        return run(db, dict(start='2026-01-01', end=end, cutoff=end, codes=codes, window=5, rule=rule))
    early = scan('2026-12-09')
    assert not any(r.get('archived') or r.get('suspended') for r in early['audit'])
    assert all(r['close'] is None for r in early['audit'] if r['code']==codes[0])
    result = scan('2026-12-21')
    days = [r[0] for r in db.execute("select date from calendar where date between '2025-09-01' and '2026-12-21' order by date")]
    lookup = {(r['code'],r['date']):r for r in result['audit']}
    for r in early['audit']:
        if r['code']!=codes[0]:
            b = lookup[r['code'],r['date']]
            assert (b['base'],b['filters'],b['reason']) == (r['base'],r['filters'],r['reason'])
    assert len(lookup)==len([d for d in days if d>='2026-01-01'])*len(codes)
    changes = 0
    for code in codes:
        table = 'ended_history_bar join ended_history_archive on archive_sha256=sha256' if code==codes[0] else 'bars'
        quotes = {d:(hi*f,c*f,f) for d,hi,c,f in db.execute(
            'select date, high, close, adj_factor from '+table+' where code=? and volume>0', (code,))}
        for i,d in enumerate(days):
            if d<'2026-01-01':
                continue
            audit = lookup[code,d]
            if d not in quotes or any(x not in quotes for x in days[i-20:i]):
                assert audit['base'][0]['passed'] is None
                continue
            high = max(quotes[x][0] for x in days[i-20:i])
            assert math.isclose(high,audit['base'][0]['limit'])
            assert (quotes[d][1]>high)==audit['base'][0]['passed']
            changes += quotes[d][2]!=quotes[days[i-1]][2]
        events = [days.index(e['date']) for e in result['events'] if e['code']==code]
        assert all(b-a>=5 for a,b in zip(events,events[1:]))
    archived = sum(bool(r.get('archived')) for r in lookup.values())
    stopped = sum(bool(r.get('suspended')) for r in lookup.values())
    assert archived==89 and stopped==2 and changes>0
    assert lookup['600228.SH','2026-06-22']['suspended']
    assert all(r['close'] is None for r in lookup.values() if r.get('suspended'))
    print('daily checks',len(lookup),'recovered',archived,'suspended',stopped,'factor changes',changes)
    print('events',len(result['events']),'pre-archive exclusion and unchanged ordinary signals passed')


if __name__=='__main__':
    if not __debug__:
        raise SystemExit('Assertions required')
    with sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+'?mode=ro',uri=True) as db:
        db.execute('BEGIN')
        check(db)
