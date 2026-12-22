import json
import re
import sys
import subprocess
import os
import time
from contextlib import contextmanager
from uuid import uuid4
from pathlib import Path

if os.name == "nt":
    import msvcrt
else:
    import fcntl
from datetime import date
from .storage import library, save, stamp


def fund_ranking(limit: int = 20) -> dict:
    """Freeze and return stock-fund share-class ranking by trailing one-year performance."""
    from .funds import rankings

    if not 1 <= limit <= 100:
        raise ValueError("limit 须在 1–100 内")
    return rankings(limit)


def fund_holdings(code: str, year: int) -> dict:
    """Read one public fund's disclosed quarterly holdings, shares and NAV weights."""
    from .funds import holdings

    if not re.fullmatch("[0-9]{6}", code) or not 2000 <= year <= date.today().year:
        raise ValueError("基金代码或年度无效")
    return holdings(code, year)


def fund_holdings_changes(
    year: int, stock: str = "", study_id: str = "", offset: int = 0, limit: int = 30
) -> dict:
    """Query a frozen fund study. List available studies or page changes and common holders for one security."""
    if (
        not 2000 <= year <= date.today().year
        or not 0 <= offset
        or not 1 <= limit <= 100
    ):
        raise ValueError("年份或分页无效")
    directory = library() / "studies/funds" / str(year)
    if not study_id:
        return {
            "year": year,
            "studies": sorted(p.stem[6:] for p in directory.glob("study-*.json")),
        }
    if not re.fullmatch("[a-f0-9]{32}", study_id):
        raise ValueError("研究编号无效")
    data = json.loads((directory / f"study-{study_id}.json").read_bytes())
    from .market import symbol

    digits = symbol(stock)[:6] if stock else ""
    changes = [r for r in data["changes"] if not digits or r["stock"] == digits]
    return dict(
        id=study_id,
        observed=data["observed"],
        scope=data["scope"],
        interpretation=data["interpretation"],
        failures=data["failures"],
        stocks=len(data["holdings"]),
        comparable=len(changes),
        changes=changes[offset : offset + limit],
        holders=data["holdings"].get(digits, []) if digits else [],
        ranking_snapshot=data.get("ranking_snapshot"),
        source_snapshots={
            r["fund"]: data.get("fund_snapshots", {}).get(r["fund"])
            for r in changes[offset : offset + limit]
        },
    )


@contextmanager
def _job_lock(path):
    with path.open("a+b") as lock:
        lock.seek(0)
        try:
            if os.name=="nt":
                msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            else:
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError as exc:
            import errno
            if exc.errno not in (errno.EACCES,errno.EAGAIN,errno.EDEADLK):
                raise
            yield False
            return
        # The descriptor stays open for this scope. Closing releases the lock.
        yield True


def fund_study_job(year: int, limit: int = 100, start: bool = False) -> dict:
    """Read or explicitly start a background top-fund study. Poll for its snapshot ID; same date and inputs reuse the job."""
    if not 1 <= limit <= 100 or not 2000 <= year <= date.today().year:
        raise ValueError("年份或基金数量超限")
    root = library() / "studies/jobs"
    root.mkdir(parents=True, exist_ok=True)
    key = f"{date.today().isoformat()}-{year}-{limit}"
    state = root / (key + ".json")
    running={"job":key,"status":"running"}
    with _job_lock(root/(key+".launch.lock")) as launcher:
        if not launcher:
            return running
        with _job_lock(root/(key+".lock")) as idle:
            if not idle:
                return running
            previous=json.loads(state.read_bytes()) if state.exists() else {}
            if not start or previous.get("status")=="done":
                return previous or {"job":key,"status":"not_started"}
        # Wait until the child has its own lock. No inherited file descriptors.
        marker=root/(uuid4().hex+".ready")
        env=dict(os.environ)
        env["PYTHONPATH"]=str(Path(__file__).resolve().parents[1])
        proc=subprocess.Popen([sys.executable,"-P","-m",__name__,str(year),str(limit),key,marker.name],
            env=env,start_new_session=os.name!="nt",
            creationflags=subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0,
            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            until=time.monotonic()+10
            while not marker.exists():
                if proc.poll() is not None:
                    if marker.exists():
                        break
                    raise RuntimeError("基金研究进程启动失败")
                if time.monotonic()>=until:
                    proc.kill()
                    proc.wait()
                    raise RuntimeError("基金研究进程启动超时")
                time.sleep(.04)
        finally:
            marker.unlink(missing_ok=True)
    return running


def _perform(year,limit,key,dest):
    try:
        from .fund_study import study
        result = study(int(limit), int(year))
        save(
            dest,
            dict(
                job=key,
                status="done",
                study_id=result["id"],
                failures=result["failures"],
                finished=stamp(),
            ),
        )
    except Exception as error:
        save(
            dest,
            dict(
                job=key, status="failed", reason=type(error).__name__, finished=stamp()
            ),
        )


if __name__ == "__main__":
    year,limit,key,ready=sys.argv[1:]
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}-[0-9]{1,3}",key) or not re.fullmatch(r"[a-f0-9]{32}\.ready",ready):
        raise SystemExit("invalid job")
    root=library()/"studies/jobs"
    dest=root/(key+".json")
    with _job_lock(root/(key+".lock")) as acquired:
        (root/ready).touch(exist_ok=False)
        if acquired and (not dest.exists() or json.loads(dest.read_bytes()).get("status")!="done"):
            _perform(year,limit,key,dest)
