"""Arithmetic regression only. Never populate the application with these teaching examples."""
from pathlib import Path
import sys
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from idea_signals import evaluate, compare
from fund_mechanical import metric_series


def verify():
    ratios = [1.8, 1.3, 2.2, 1.5, 2.4, 1.2, 1.4, 2.1, 1.9, 1.1, 2.5, 1.7]
    changes = [-4, 6, 1, 3, -5, -2, 3, 2, 1, 1, -2, 2]
    def one(ratio, threshold):
        return evaluate({'ratio': ratio}, [{'left':'ratio','right':threshold,'op':'gte'}])[0]

    for threshold, expected in [(1.5, (8, -.25, 5)), (2, (4, -1, 2))]:
        groups = compare([dict(code=str(i), date=str(i), selected=one(r,threshold), change=v)
                          for i,(r,v) in enumerate(zip(ratios,changes))])
        assert groups['all']['count']==12 and groups['all']['average']==.5
        assert tuple(groups['included'][k] for k in ('count','average','up'))==expected
        if threshold==1.5:
            assert groups['excluded']['count']==4 and groups['excluded']['average']==2
    prices = np.array([[10.]*5+[10.], [10.]*5+[20.], [10.]*5+[21.]])
    volumes = np.array([[10000.]*5+[14999.], [10000.]*5+[15000.], [0.]*5+[10000000.]])
    with np.errstate(all='ignore'):
        metrics = metric_series(dict(line=dict(kind='prior_high',sessions=5),ratio=dict(kind='volume_ratio',sessions=5)),prices,prices,prices,volumes)
    assert [one(v,1.5) for v in metrics['ratio']]==[False,True,None]
    assert list(metrics['line'])==[10.,10.,10.]
    assert not evaluate({'close':10.,'line':10.},[{'left':'close','right':'line','op':'gt'}])[0]
    print('PASS teaching arithmetic and boundary conditions')


if __name__=='__main__':
    verify()
