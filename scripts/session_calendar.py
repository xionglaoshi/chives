"""Keep the installed calendar immutable and the local copy append-only."""
import json
import sys
from datetime import date
from pathlib import Path
from tempfile import NamedTemporaryFile


def read_days(path):
    return _parse_days(path.read_bytes())


def _parse_days(raw):
    days=json.loads(raw)
    if not isinstance(days,list) or not days or not all(isinstance(d,str) for d in days):
        raise ValueError("交易日历格式异常")
    if sorted(set(days))!=days or any(
        date.fromisoformat(d).isoformat()!=d for d in days
    ):
        raise ValueError("交易日历格式异常")
    return days


def extend(seed: Path, target: Path, candidate=None):
    if target.is_symlink() or target.resolve()==seed.resolve():
        raise ValueError("不能覆盖发行日历或链接")
    packaged=read_days(seed)
    current=read_days(target) if target.exists() else []
    # A newer distribution can correct dates within its own coverage.
    baseline=packaged+[d for d in current if d>packaged[-1]]
    days=baseline if candidate is None else candidate
    if days[:len(baseline)]!=baseline:
        raise ValueError("新日历缺少或改写已有交易日")
    if days==current:
        return False
    return _replace(target, days)


def _replace(target, days, original=None):
    target.parent.mkdir(parents=True,exist_ok=True)
    with NamedTemporaryFile(dir=target.parent,delete=False) as stream:
        tmp=Path(stream.name)
    try:
        tmp.write_bytes(json.dumps(days).encode())
        read_days(tmp)
        if original is not None and (target.is_symlink() or target.read_bytes() != original):
            raise OSError("交易日历已变更，请重新启动")
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)
    return True


def prepare_calendar(seed: Path, target: Path):
    """At startup only, preserve unreadable cache bytes before rebuilding."""
    if target.is_symlink() or target.resolve() == seed.resolve():
        raise ValueError("不能覆盖发行日历或链接")
    if not target.exists():
        return extend(seed, target)
    original = target.read_bytes()
    try:
        _parse_days(original)
    except (ValueError, RecursionError):
        packaged = read_days(seed)
        with NamedTemporaryFile(dir=target.parent, prefix="trade_calendar.invalid-",
                                suffix=".bak", delete=False) as backup:
            backup.write(original)
        if Path(backup.name).read_bytes() != original:
            raise OSError("交易日历备份校验失败")
        _replace(target, packaged, original)
        print(f"本地交易日历损坏，已保留 {Path(backup.name).name}，恢复发行日历。", file=sys.stderr)
        return True
    return extend(seed, target)
