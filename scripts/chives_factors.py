"""Content-addressed, anonymous research factors. No prices or identifiers on the wire."""
import argparse
from contextlib import contextmanager
try:
    import fcntl
except ImportError:
    fcntl = None
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import time
import urllib.request

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
BASE = 'https://150.158.11.154/chives-data/v1/'
SCHEMA = 'close124-ma-vol-v1'
CACHE = ROOT / 'runtime' / 'research-factors' / 'v1'
ROW = np.dtype([('key', 'S16'), ('signals', 'u1'), ('vol60', '<f8')])
LIMIT = 8 << 20


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def keys(windows):
    return np.fromiter((hashlib.sha256(row).digest()[:16] for row in
                        np.ascontiguousarray(windows, dtype='<f8')), dtype='S16', count=len(windows))


def compute(c):
    """Exactly the scan's 124 trailing valid closes, never a calendar forward fill."""
    c = np.ascontiguousarray(c, dtype='<f8')
    if c.ndim != 2 or c.shape[1] != 124 or not np.isfinite(c).all() or (c <= 0).any():
        raise ValueError('invalid close window')
    out = np.empty(len(c), dtype=ROW)
    out['key'] = keys(c)
    below = np.ones(len(c), bool)
    for offset in range(5):
        end = 124 - offset
        mean = c[:, end-120:end].mean(1)
        below &= c[:, end-1] < mean
    bits = below.astype('u1')
    for i, n in enumerate((10, 20, 60, 120), 1):
        bits |= (c[:, -1] > c[:, -n:].mean(1)).astype('u1') << i
    out['signals'] = bits
    out['vol60'] = np.diff(np.log(c[:, -61:]), axis=1).std(1)
    return out


def build(db_path, directory, start, end):
    # A pack contains only derived, unordered statistics, keyed by exact input content.
    with sqlite3.connect(db_path.resolve().as_uri()+'?mode=ro', uri=True) as db:
        db.execute('BEGIN')
        days = [r[0] for r in db.execute('SELECT date FROM calendar WHERE date<=? ORDER BY date', (end,))]
        selected = [d for d in days if d >= start]
        if not selected:
            raise ValueError('empty range')
        first = days[max(0, days.index(selected[0])-335)]
        parts = {}
        through = ""
        for code, in db.execute('SELECT DISTINCT code FROM bars'):
            rows = db.execute('''SELECT date,close*adj_factor FROM bars WHERE code=? AND date BETWEEN ? AND ?
                AND volume>0 AND adj_factor>0 AND low>0 AND high>=low AND open BETWEEN low AND high
                AND close BETWEEN low AND high ORDER BY date''', (code, first, end)).fetchall()
            if len(rows) < 124:
                continue
            dates, values = zip(*rows)
            windows = np.lib.stride_tricks.sliding_window_view(np.array(values), 124)
            cut = int(np.searchsorted(dates[123:], start))
            if cut >= len(windows):
                continue
            records = compute(windows[cut:])
            for day, row in zip(dates[123+cut:], records, strict=True):
                through = max(through, day)
                parts.setdefault(day[:7], bytearray()).extend(row.tobytes())
    if not through:
        raise ValueError('no eligible windows')
    manifest = {'schema': SCHEMA, 'through': through,
                'months': {}}
    for month, data in sorted(parts.items()):
        records = np.frombuffer(data, dtype=ROW)
        blob = np.unique(records).tobytes()
        if not 0 < len(blob) <= LIMIT:
            raise ValueError(month)
        atomic(directory / (month+'.bin'), blob)
        manifest['months'][month] = {'bytes': len(blob), 'sha256': hashlib.sha256(blob).hexdigest()}
    atomic(directory/'index.json', json.dumps(manifest, sort_keys=True).encode())
    return manifest


def download(name, limit):
    with urllib.request.urlopen(BASE+name, timeout=6) as r:
        data = r.read(limit+1)
        if len(data) > limit:
            raise ValueError('oversize')
        return data


def verified(blob, item):
    return (len(blob) == item['bytes'] and 0 < len(blob) <= LIMIT and len(blob) % ROW.itemsize == 0
            and hashlib.sha256(blob).hexdigest() == item['sha256'])


@contextmanager
def download_lock(path):
    if fcntl is None:
        yield
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_name(path.name+".lock").open("a") as lock:
        deadline = time.monotonic()+15
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise TimeoutError("factor cache busy")
                time.sleep(.05)
        yield


def fetch(months, cache=CACHE, refresh=False, through=None):
    index = cache/'index.json'
    def cached():
        try:
            info = json.loads(index.read_bytes())
            if info.get('schema') == SCHEMA and isinstance(info.get('months'), dict):
                return info
        except (OSError, ValueError, AttributeError):
            pass
        return None
    def stale(info):
        if info is None:
            return True
        lagging = through and str(info.get('through', '')) < through
        return time.time()-index.stat().st_mtime > (900 if lagging else 21600)
    info = cached()
    if refresh or stale(info):
        with download_lock(index):
            info = cached()
            if refresh or stale(info):
                data = download('index.json', 65536)
                info = json.loads(data)
                if not isinstance(info,dict) or info.get('schema') != SCHEMA or not isinstance(info.get('months'), dict):
                    raise ValueError('bad schema')
                atomic(index, data)
    def sync(month):
        if not re.fullmatch(r'\d{4}-\d{2}', month) or month not in info['months']:
            return 0
        item = info['months'][month]
        path = cache/(month+'.bin')
        if path.is_file() and verified(path.read_bytes(), item):
            return 0
        with download_lock(path):
            if path.is_file() and verified(path.read_bytes(), item):
                return 0
            # A concurrent refresh may have changed the current month.
            if (cached() or {}).get('months', {}).get(month) != item:
                raise ValueError('factor index changed')
            blob = download(path.name, LIMIT)
            if not verified(blob, item):
                raise ValueError('checksum')
            if (cached() or {}).get('months', {}).get(month) != item:
                raise ValueError('factor index changed')
            atomic(path, blob)
            return len(blob)
    with ThreadPoolExecutor(max_workers=3) as pool:
        return sum(pool.map(sync, sorted(set(months))))


def pack(month, cache=CACHE):
    if not re.fullmatch(r'\d{4}-\d{2}', month):
        raise ValueError('month')
    index = json.loads((cache/'index.json').read_bytes())
    if index['schema'] != SCHEMA:
        raise ValueError('schema')
    blob = (cache/(month+'.bin')).read_bytes()
    if not verified(blob, index['months'][month]):
        raise ValueError('checksum')
    rows = np.frombuffer(blob, dtype=ROW)
    if (rows['signals'] > 31).any() or not np.isfinite(rows['vol60']).all() or (rows['vol60'] < 0).any():
        raise ValueError('values')
    return rows


def lookup(rows, windows):
    k = keys(windows)
    indices = np.searchsorted(rows['key'], k).clip(max=len(rows)-1)
    result = rows[indices]
    return result['key'] == k, result


def warm_months(months, through, cache):
    if os.environ.get('CHIVES_FACTORS') in ('off','offline'):
        return
    marker = cache/'offline'
    try:
        if not marker.exists() or time.time()-marker.stat().st_mtime > 900:
            fetch(months, cache, through=through)
    except (OSError, ValueError, KeyError, TypeError):
        try:
            cache.mkdir(parents=True, exist_ok=True)
            marker.touch()
        except OSError:
            pass


def scanner_factors(day, c, cache=CACHE):
    month = day[:7]
    if os.environ.get('CHIVES_FACTORS') == 'off':
        return None
    try:
        warm_months([month], day, cache)
        rows = pack(month, cache)
        hit, result = lookup(rows, c[:, -124:])
        if not hit.any():
            return None
        return hit, result
    except (OSError, ValueError, KeyError, TypeError):
        return None


class TrendLibrary:
    """Use cached monthly statistics in multi-year optimisation without per-stock I/O."""
    def __init__(self, days, cache=CACHE, *, online=False):
        self.months = {}
        if os.getenv('CHIVES_FACTORS') == 'off':
            return
        months = sorted({d[:7] for d in days})
        if online and months:
            warm_months(months, max(days), cache)
        for month in months:
            try:
                records = pack(month,cache)
            except (OSError, ValueError, TypeError, KeyError):
                continue
            self.months[month] = (records['key'].copy(), records['signals'].copy())

    def below(self, dates, close, ma120):
        # Each call covers one listing episode. No stitching across a relisting.
        result = np.zeros(len(close),bool)
        hits = 0
        if len(close) < 124:
            return result, hits
        windows = np.lib.stride_tricks.sliding_window_view(np.asarray(close),124)
        local = np.ones(len(windows),bool)
        if self.months:
            dates = np.asarray(dates[123:])
            for month,(axis, signals) in self.months.items():
                if month < dates[0][:7] or month > dates[-1][:7]:
                    continue
                lo,hi = dates.searchsorted([month+'-01',month+'-32'])
                if hi == lo:
                    continue
                k = keys(windows[lo:hi])
                ix = axis.searchsorted(k).clip(max=len(axis)-1)
                hit = axis[ix] == k
                ids = np.flatnonzero(hit)+lo
                local[ids] = False
                hits += len(ids)
                result[123+ids] = signals[ix[hit]] & 1
        indices = np.flatnonzero(local)
        if len(indices):
            offsets = indices[:,None]+np.arange(5)
            result[indices+123] = (np.asarray(close)[119:] < np.asarray(ma120)[119:])[offsets].all(1)
        return result, hits


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('action', choices=['build','sync'])
    p.add_argument('--daily', type=Path, default=ROOT/'runtime/marketdata/daily.sqlite')
    p.add_argument('--directory', type=Path)
    p.add_argument('--start', required=True)
    p.add_argument('--end', required=True)
    args = p.parse_args()
    if args.action == 'build':
        if not args.directory:
            p.error('specify output directory')
        print(json.dumps(build(args.daily, args.directory, args.start, args.end)))
    else:
        days = json.loads((ROOT/'config/trade_calendar.json').read_text())
        print(fetch({d[:7] for d in days if args.start <= d <= args.end}, args.directory or CACHE, True))
