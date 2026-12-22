"""Collect public ranking rows for one installation. No model, browser, or release feed."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
import json
import os
from pathlib import Path
import sys
import tempfile

import sources
from analytics import emerging, enrich
from quality import expected_tables
from world import world

DEFINITIONS = json.loads((sources.ROOT / 'config/opportunity-boards.json').read_text(encoding='utf-8'))
COLUMNS = {k: v['columns'] for k, v in DEFINITIONS.items()}


def save(path, obj):
    data = json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.close()
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


@contextmanager
def exclusive(folder):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder/'collector.lock').open('a+b') as lock:
        if os.name == 'nt':
            import msvcrt
            if not lock.tell():
                lock.write(b'0')
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def collect(folder):
    history = folder/'hk-units.json'
    hk = json.loads(history.read_text(encoding='utf-8')) if history.exists() else {}
    jobs = {'flow':sources.flows, 'rating':sources.ratings, 'popular':sources.popular,
            'authors':sources.authors, 'private':sources.private, 'global':lambda: world(hk)}
    result, boards, errors = {}, {}, {}
    with ThreadPoolExecutor(5) as pool:
        tasks = {key:pool.submit(fn) for key,fn in jobs.items()}
        for key,job in tasks.items():
            try:
                result[key] = job.result()
            except Exception as exc:
                errors[key] = type(exc).__name__ + ': ' + str(exc)[:200]
    if hk:
        save(history,dict(sorted(hk.items())[-30:]))
    if 'flow' in result:
        boards['in'], boards['out'], flow = result['flow']
    if 'popular' in result:
        boards['popular'], popularity = result['popular']
    if 'rating' in result:
        boards['rating'], brokers = result['rating']
    if all(k in result for k in ('flow','popular','rating')):
        try:
            boards['emerging'] = emerging(flow,popularity,brokers,boards['in']['asOf'])
        except Exception as exc:
            errors['emerging'] = str(exc)[:200]
    boards.update({k:result[k] for k in ('private','authors','global') if k in result})
    # A failed equity quote feed does not veto an independently calculated ETF board.
    stocks = {k:b for k,b in boards.items() if k!='global'}
    try:
        enrich(stocks.values())
    except Exception as exc:
        errors['quotes'] = str(exc)[:200]
    return publish(folder,boards,errors)


def publish(folder, boards, errors):
    stamp = datetime.now(sources.ZONE).isoformat(timespec='seconds')
    missing = []
    for key,spec in DEFINITIONS.items():
        try:
            board = dict(boards[key],title=spec['title'],columns=spec['columns'])
            expected_tables({'boards':{key:board}}, {key:spec['columns']})
            save(folder/(key+'.json'), {'id':key,'publishedAt':stamp,'board':board})
        except (KeyError,ValueError,TypeError) as exc:
            missing.append(key)
            errors.setdefault(key,str(exc)[:200])
    # Keep diagnostics on this device, including the failing field when a row is incomplete.
    save(folder/'diagnostics.json', {'at':stamp, 'missing':missing, 'issues':errors})
    if errors:
        print(json.dumps(errors,ensure_ascii=True),file=sys.stderr)
    return {'missing':missing}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', type=Path, required=True)
    parser.add_argument('--due', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.due:
        sys.exit(0)  # Old standalone timers must not produce a second refresh.
    with exclusive(args.data):
        print(json.dumps(collect(args.data)))
