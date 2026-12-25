"""Disposable local caches only. No serialized Python objects and no orders."""
import hashlib
import io
import os
from pathlib import Path
import zipfile

import numpy as np
import pandas as pd
from chives_factors import atomic, CACHE


def cached_arrays(path, token, create):
    try:
        with np.load(path, allow_pickle=False) as data:
            if data['token'].item() == token:
                result = {k: data[k] for k in data.files if k != 'token'}
                return result
    except (OSError, KeyError, ValueError, EOFError, zipfile.BadZipFile):
        pass
    result = create()
    try:
        output = io.BytesIO()
        np.savez(output, token=token, **result)
        atomic(path, output.getvalue())
    except OSError:
        pass
    return result


def fingerprint(*arrays):
    h = hashlib.sha256()
    for a in arrays:
        h.update(str((a.shape, a.dtype)).encode())
        h.update(np.ascontiguousarray(a))
    return h.hexdigest()


def context(a, eligible, directory=None):
    def calculate():
        vol = pd.DataFrame(a['close']).pct_change(fill_method=None).rolling(20).std().to_numpy()
        valid = eligible & np.isfinite(a['ma60'])
        def breadth(key):
            return ((a['close'] > a[key]) & valid).sum(1) / np.maximum(1, valid.sum(1))
        return dict(vol=vol, slow=breadth('ma60'), fast=breadth('ma20'))
    if directory is None or os.getenv('CHIVES_FACTORS') == 'off':
        return calculate()
    key = fingerprint(a['close'], a['ma60'], a['ma20'], eligible)
    return cached_arrays(directory/'context-v1.npz', key, calculate)


def indicators(day, c, h, l, v, shared, cache=CACHE):
    def calculate():
        factors = shared() if callable(shared) else shared
        hit = np.zeros(len(c), bool) if factors is None else factors[0]
        below = np.empty(len(c), bool)
        vol = np.empty(len(c))
        if factors is not None:
            below[hit] = factors[1]['signals'][hit] & 1
            vol[hit] = factors[1]['vol60'][hit]
        local = c[~hit]
        vol[~hit] = np.diff(np.log(local[:, -61:]), axis=1).std(1)
        below[~hit] = np.logical_and.reduce([
            local[:, -1-i] < local[:, -120-i:253-i].mean(1) for i in range(5)])
        items = {'vol': vol, 'below': below, 'known': np.isfinite(c[:, -124:]).all(1)}
        for n in (10, 20, 60, 120):
            items['ma'+str(n)] = c[:, -n:].mean(1)
        items['sd'] = c[:, -20:].std(axis=1)
        items['vr'] = v[:, -1] / v[:, -21:-1].mean(1)
        prev = c[:, -21:-1]
        items['atr'] = np.maximum(h[:, -20:]-l[:, -20:], np.maximum(
            abs(h[:, -20:]-prev), abs(l[:, -20:]-prev))).mean(1)
        bands = pd.DataFrame(c.T).rolling(20)
        items['bandwidth'] = (4*bands.std(ddof=0)/bands.mean()).to_numpy()[-64:]
        return items
    if cache is None:
        return calculate()
    return cached_arrays(cache/'local'/(day+'.npz'), fingerprint(c,h,l,v), calculate)


def aligned(frame, codes):
    """Scatter the most recent 253 valid rows per security once for all five series."""
    rows = frame[frame.code.isin(codes)]
    lag = rows.groupby('code', sort=False).cumcount(ascending=False).to_numpy()
    keep = lag <= 252
    raw = rows.loc[keep]
    index = (codes.get_indexer(raw.code), 252-lag[keep])
    factors = raw.adj_factor.to_numpy()
    arrays = []
    for name in ('close','high','low','open','volume'):
        target = np.full((len(codes),253), np.nan)
        values = raw[name].to_numpy()
        target[index] = values if name == 'volume' else values*factors
        arrays.append(target)
    return raw, arrays


def generation(path):
    """Invalidate at SQLite file change, including uncheckpointed transactions."""
    def stamp(p):
        try:
            st = p.stat()
            return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        except FileNotFoundError:
            return None
    return str((path.resolve(), stamp(path), stamp(Path(str(path)+'-wal'))))


def partitioned_frame(db, path, start, day, version, cache=CACHE):
    """Cache only completed months. Filter listing episodes at the simulated day."""
    if version != generation(path):
        return None
    original = version
    cutoff = db.execute("SELECT 1 FROM sqlite_temp_master WHERE name='ended_history_cutoff'").fetchone()
    if cutoff:
        overlay = db.execute('''SELECT max(observed_at) FROM ended_history_archive
            WHERE observed_at<=(SELECT value FROM ended_history_cutoff)''').fetchone()[0]
        version += str(overlay)
    listed = dict(db.execute('SELECT code,list_date FROM listed_securities'))
    columns = 'code date open high low close volume amount adj_factor'.split()
    parts = []
    for month in pd.period_range(start, day, freq='M'):
        lo, hi = str(month)+'-01', min(day, str(month)+'-31')
        def read():
            frame = pd.read_sql_query('''SELECT code,date,open,high,low,close,volume,amount,adj_factor
                FROM bars WHERE date BETWEEN ? AND ? AND volume>0 AND adj_factor>0 AND low>0
                AND high>=low AND open BETWEEN low AND high AND close BETWEEN low AND high''',
                db, params=(lo,hi))
            result = {}
            for name in ('code','date'):
                values, axis = pd.factorize(frame[name])
                result[name] = values.astype('i4')
                result[name+'_axis'] = np.asarray(axis, dtype='U')
            for name in columns[2:]:
                result[name] = frame[name].to_numpy(dtype='i8' if name=='volume' else 'f8')
            return result
        if hi == day:
            # Never inspect the rest of the simulated month.
            data = read()
        else:
            data = cached_arrays(cache/'months'/(str(month)+'.npz'), version, read)
        axis = data['code_axis']
        dates = data['date_axis']
        if not len(axis):
            continue
        listing = np.asarray([listed.get(c,'9999-12-31') for c in axis])
        mask = (dates[data['date']] >= start) & (dates[data['date']] >= listing[data['code']])
        frame = pd.DataFrame({k:data[k][mask] for k in columns[2:]})
        frame['code'] = axis.astype(object)[data['code'][mask]]
        frame['date'] = dates.astype(object)[data['date'][mask]]
        frame['list_date'] = listing.astype(object)[data['code'][mask]]
        parts.append(frame)
    if not parts or generation(path) != original:
        return None
    return pd.concat(parts, ignore_index=True).sort_values(['code','date'], ignore_index=True)


def technical_panel(daily, latest, risk, directory, prepare, shared=None):
    """Cache the unfiltered technical universe, before any candidate/model overrides."""
    import json
    import tempfile
    from chives_factors import ROOT
    lookup = getattr(shared, "risk", None)
    digest = shared.stats.get("riskHash") if lookup is not None else None
    if lookup is not None and not digest:
        raise ValueError("公共选股状态缺少来源摘要")
    def build():
        extra = {"public_risk": lookup} if lookup is not None else {}
        return prepare(daily, latest, risk_dir=risk, **extra)
    if os.getenv('CHIVES_FACTORS') == 'off':
        return build()
    base = risk or daily.resolve().parent/'research-status'
    calendar = Path(os.getenv('CHIVES_TRADING_CALENDAR', ROOT/'config/trade_calendar.json'))
    def revision():
        paths = [calendar, Path(__file__), Path(prepare.__code__.co_filename)]
        paths.extend(sorted((ROOT/'packages/cn-daily-store/src/cn_daily_store').glob('*.py')))
        paths.extend(sorted(p for p in base.glob('*') if p.is_file()))
        h = hashlib.sha256(str((latest,digest,generation(daily),np.__version__,pd.__version__)).encode())
        for file in paths:
            h.update(str(file).encode())
            h.update(str((file.stat().st_mtime_ns, file.stat().st_size, file.stat().st_ctime_ns)).encode())
        return h.hexdigest()
    try:
        token = revision()
    except OSError:
        return build()
    path = directory/'technical-v1.npz'
    try:
        with np.load(path, allow_pickle=False) as data:
            if data['token'].item() == token:
                days, codes, audit, signals = json.loads(data['meta'].tobytes())
                return (days, codes, data['status'], data['members'],
                        {k[2:]:data[k] for k in data.files if k.startswith('p_')},
                        {k[2:]:data[k] for k in data.files if k.startswith('x_')},
                        {(k,i):list(map(tuple,rows)) for k,i,rows in signals},
                        data['eligible'], audit)
    except (OSError, KeyError, ValueError, EOFError, zipfile.BadZipFile):
        pass
    result = build()
    days, codes, status, members, prices, exits, signals, eligible, audit = result
    try:
        if token != revision():
            return result
        directory.mkdir(parents=True, exist_ok=True)
        meta = json.dumps([days, codes, audit, [(k,int(i),rows) for (k,i),rows in signals.items()]],
                          separators=(',',':')).encode()
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as f:
            tmp = Path(f.name)
            try:
                np.savez(f, token=token, meta=np.frombuffer(meta, dtype='u1'), status=status,
                         members=members, eligible=eligible,
                         **{'p_'+k:v for k,v in prices.items()}, **{'x_'+k:v for k,v in exits.items()})
                f.flush()
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)
    except OSError:
        pass
    return result
