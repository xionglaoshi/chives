"""A lower valuation alone never reactivates a previously disclosed annual report."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import sys
import numpy as np

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root/"scripts"), *(str(d) for d in (root/"packages").glob("*/src"))]
import fund_turnaround as annual

def run():
    codes = [f"60000{i}.SH" for i in range(4)]
    policy = dict(priorMax=5, pbPct=25, discountPct=15, momentumPct=0)
    prices = np.full((4, 252), 10.)
    prices[:, -1] = 7.
    reports = {c: dict(NOTICE_DATE="2026-04-20") for c in codes}
    values = {c: {"pb": i+1} for i,c in enumerate(codes)}
    universe = {"close": SimpleNamespace(to_dict=lambda: {})}
    class Rows(dict):
        iloc = [SimpleNamespace(adj_factor=1.)]*4
    def score(_a, _b, _c, period, code):
        checks = {str(i): period.startswith('2025') and code!=codes[-1] for i in range(5)}
        checks.update(positiveRoa=True, positiveCfo=True, roaImproved=True)
        return checks, dict(netAssets=10, priorRoa=0)
    def item(code, j, watch, buy, sell, delta, anchor, target, factor, extra):
        return dict(code=code,events=['观察']+(['可买入'] if buy else []),evidence=dict(score=delta,**extra))
    def read(day, prior, monthly=True):
        return annual.screen(day,None,monthly,prior,None,Rows(universe),codes,np.ones(4,dtype=bool),
                             dict.fromkeys(codes,'sample'),prices,item,policy,8)[0]
    with patch.object(annual,'read_statement_table',return_value=(reports,None)), \
         patch.object(annual,'valuation_evidence',return_value=values),patch.object(annual,'score_items',score):
        initial=read('2026-04-30','2026-03-31')
        assert [r['code'] for r in initial if '可买入' in r['events']]==codes[:1]
        assert len(initial)==3 and all(r.get('waveEntryAllowed') is False for r in initial[1:])
        assert not read('2026-05-12','2026-04-30',False)
        values[codes[1]]['pb']=.8
        later=read('2026-05-29','2026-04-30')
        assert len(later)==3 and all(r['events']==['观察'] and not r['waveEntryAllowed'] for r in later)
        cheap=next(r for r in later if r['code']==codes[1])
        assert cheap['evidence']['mechanicalMetrics']['priceReady']==1
        reports[codes[1]]['UPDATE_DATE']='2026-05-29'
        assert codes[1] not in {r['code'] for r in read('2026-05-29','2026-04-30')}
        reports[codes[1]]['UPDATE_DATE']='2026-05-25'
        assert [r['code'] for r in read('2026-05-29','2026-04-30') if '可买入' in r['events']]==[codes[1]]
    print('Annual observation, repricing, point-in-time and actual filing updates passed.')

if __name__=='__main__':
    run()
