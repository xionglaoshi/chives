"""After-close scheduler: daily store update, engine step, alert table fill."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import sys
import threading
from contextlib import closing
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory
from typing import Any, Protocol

from cn_daily_store import DailyStore
from cn_daily_store.db import SHANGHAI, repo_root
from surge_engine.market import verified_warmup_limits, warmup_cutoff
from surge_engine.replay import SPEC_VERSION, WARMUP_DAYS

from .coverage import LOOKBACK_SESSIONS, MIN_COVERAGE, coverage_for, daily_coverage
from .service import HubService

logger = logging.getLogger(__name__)


class MissingSessionNames(RuntimeError):
    """The entire listed universe lacks names at the decision cutoff."""


def missing_all_names(coverage: dict[str, Any]) -> bool:
    return coverage["expected"] > 0 and coverage.get("unknown_names") == coverage["expected"]


class EngineRunner(Protocol):
    def latest_trading_day(self, on_or_before: date | None = None) -> str | None: ...

    def last_calculated(self) -> str | None: ...

    def has_state(self) -> bool: ...

    def verified(self, day: str) -> bool: ...

    def require_coverage(self, day: str, after: str | None) -> dict[str, Any]: ...

    def record_coverage(self, day: str, coverage: dict[str, Any]) -> None: ...

    def cancel(self) -> None: ...

    def capture_names(self) -> None: ...

    def update(self, day: str | None = None) -> None: ...

    def step(self, day: str, *, warmup_as_of: str | None = None) -> None: ...

    def replay(self, start: str, end: str) -> None: ...


class SubprocessRunner:
    """Runs the two local CLIs; strategy-hub never fetches market data itself."""

    def __init__(
        self,
        *,
        daily_db: Path,
        surge_db: Path,
        surge_state: Path,
        python: str | None = None,
    ) -> None:
        self.daily_db = Path(daily_db)
        self.surge_db = Path(surge_db)
        self.surge_state = Path(surge_state)
        self.python = python or sys.executable
        self._process_lock = threading.Lock()
        self._process: subprocess.Popen[str] | None = None
        self._cancelled = False

    def cancel(self) -> None:
        with self._process_lock:
            self._cancelled = True
            if self._process is not None and self._process.poll() is None:
                self._process.terminate()

    def _run(self, args: list[str], *, timeout: int | None = None) -> None:
        with self._process_lock:
            if self._cancelled:
                raise RuntimeError("策略调度已停止")
            child = subprocess.Popen(
                [self.python, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                encoding="utf-8", errors="replace",
            )
            self._process = child
        try:
            timeout = timeout or (7200 if args[1] == "cn_daily_store" else 1800)
            try:
                stdout, stderr = child.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                child.kill()
                child.communicate()
                raise RuntimeError(f"{args[1]} 超过 {timeout} 秒，已写入的日线进度保留") from None
            if child.returncode != 0:
                detail = (stderr or stdout or "").strip().splitlines()
                tail = detail[-1] if detail else f"exit {child.returncode}"
                raise RuntimeError(f"{args[1]} 失败：{tail}")
        finally:
            with self._process_lock:
                self._process = None

    def latest_trading_day(self, on_or_before: date | None = None) -> str | None:
        # The local daily calendar may end at the last successful import.
        latest = None
        try:
            with DailyStore(self.daily_db) as store:
                latest = store.latest_trading_day(on_or_before)
        except FileNotFoundError:
            pass
        if on_or_before is not None:
            try:
                published = json.loads(Path(os.environ.get("CHIVES_TRADING_CALENDAR",repo_root() / "config" / "trade_calendar.json")).read_bytes())
                dates = (date.fromisoformat(item) for item in published)
                latest = max((d for d in dates if d <= on_or_before and (latest is None or d > latest)), default=latest)
            except (OSError, ValueError, TypeError):
                logger.warning("工作台交易日历不可读，沿用日线库日期")
        return None if latest is None else latest.isoformat()

    def has_state(self) -> bool:
        if not self.surge_state.is_file():
            return False
        try:
            payload = self.surge_state.read_bytes()
            saved = json.loads(payload)["last_date"]
            if not isinstance(saved, str) or saved != self.last_calculated():
                return False
            with closing(sqlite3.connect(self.surge_db.absolute().as_uri() + "?mode=ro", uri=True, timeout=10)) as conn:
                row = conn.execute("SELECT value FROM meta WHERE key='coverage_state_sha256'").fetchone()
            return row is not None and row[0] == hashlib.sha256(payload).hexdigest()
        except (OSError, ValueError, TypeError, KeyError, sqlite3.Error):
            return False

    def last_calculated(self) -> str | None:
        if not self.surge_db.is_file():
            return None
        conn = sqlite3.connect(self.surge_db.absolute().as_uri() + "?mode=ro", uri=True, timeout=10.0)
        try:
            row = conn.execute("SELECT value FROM meta WHERE key='last_date'").fetchone()
        finally:
            conn.close()
        return None if row is None else str(row[0])

    def verified(self, day: str) -> bool:
        if not self.surge_db.is_file():
            return False
        with closing(sqlite3.connect(self.surge_db.absolute().as_uri() + "?mode=ro", uri=True, timeout=10)) as conn:
            return conn.execute("SELECT 1 FROM meta WHERE key=?", (f"coverage:{day}",)).fetchone() is not None

    def require_coverage(self, day: str, after: str | None) -> dict[str, Any]:
        coverage = coverage_for(self.daily_db, day)
        if coverage["status"] == "not_trading_day":
            return coverage
        if coverage["status"] != "complete":
            error = MissingSessionNames if missing_all_names(coverage) else RuntimeError
            raise error(f"{day} 日线不足：{coverage['valid']}/{coverage['expected']}，{coverage['reason']}")
        # Reopening an already certified state does not recompute a prior input
        # window. Advancing or rebuilding still checks all of its own inputs.
        if after is None and self.last_calculated() == day and self.verified(day) and self.has_state():
            return coverage
        with DailyStore(self.daily_db) as store:
            days = store.calendar(end=day)
            # The first-board rule inspects ten prior sessions. When advancing
            # state, also verify every intervening session the engine will walk.
            if len(days) <= LOOKBACK_SESSIONS:
                raise RuntimeError(f"{day} 日线不足：至少需要此前 {LOOKBACK_SESSIONS} 个交易日")
            if after is None:
                self._require_sessions(store, days[-LOOKBACK_SESSIONS - 1:-1])
                return coverage
            first_index = next((i for i, session in enumerate(days) if session.isoformat() > after), len(days))
            if first_index == len(days) or first_index < LOOKBACK_SESSIONS:
                raise RuntimeError(f"{day} 日线不足：推进前缺少 {LOOKBACK_SESSIONS} 个交易日")
            as_of = warmup_cutoff(days[first_index])
            warmup = {}
            for session in days[first_index - LOOKBACK_SESSIONS:first_index]:
                known, sha256 = verified_warmup_limits(store, session, as_of)
                expected = set(store.listed_universe(session, as_of=as_of))
                valid = len(expected & known.keys())
                if not expected or valid / len(expected) < MIN_COVERAGE:
                    raise RuntimeError(f"{session} 历史日线不足：{valid}/{len(expected)}，缺少可核对的前序交易状态")
                warmup[session.isoformat()] = {"valid": valid, "expected": len(expected), "archiveSha256": sha256}
            intermediate = self._require_sessions(store, days[first_index:-1])
            if intermediate:
                coverage["intermediate"] = intermediate
            coverage["warmupAsOf"] = as_of.isoformat()
            coverage["warmup"] = warmup
        return coverage

    @staticmethod
    def _require_sessions(store: DailyStore, sessions: list[date]) -> dict[str, dict[str, Any]]:
        proofs = {}
        for session in sessions:
            proof = daily_coverage(store, session.isoformat())
            if proof["status"] != "complete":
                raise RuntimeError(f"{session} 历史日线不足：{proof['valid']}/{proof['expected']}")

            proofs[session.isoformat()] = proof
        return proofs

    def record_coverage(self, day: str, coverage: dict[str, Any]) -> None:
        # Only certify sessions traversed by a completed step. Never recertify warm-up rows.
        state = self.surge_state.read_bytes()
        if json.loads(state)["last_date"] != day:
            raise RuntimeError("主升浪状态日期与覆盖凭证不符")
        state_digest = hashlib.sha256(state).hexdigest()
        current = dict(coverage)
        intermediate = current.pop("intermediate", {})
        with closing(sqlite3.connect(self.surge_db, timeout=10)) as conn, conn:
            if conn.execute("SELECT value FROM meta WHERE key='last_date'").fetchone() != (day,):
                raise RuntimeError("主升浪数据库日期与覆盖凭证不符")
            conn.executemany(
                "INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)",
                [(f"coverage:{date_key}", json.dumps(proof)) for date_key, proof in intermediate.items()],
            )
            conn.executemany(
                "INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)",
                [(f"coverage:{day}", json.dumps(current)), ("coverage_state_sha256", state_digest)],
            )
            conn.execute(
                "INSERT INTO meta(key,value) VALUES('coverage_latest',?) "
                "ON CONFLICT(key) DO UPDATE SET value=MAX(value,excluded.value)", (day,),
            )

    def capture_names(self) -> None:
        self._run(["-m", "cn_daily_store", "--db", str(self.daily_db), "capture-names"], timeout=240)

    def update(self, day: str | None = None) -> None:
        args = ["-m", "cn_daily_store", "--db", str(self.daily_db), "update"]
        if day:
            args.extend(["--date", day])
        self._run(args)
        try:
            args = ["-m", "cn_daily_store", "--db", str(self.daily_db), "capture-session-status"]
            if day:
                args.extend(["--date", day])
            self._run(args, timeout=35)
        except RuntimeError as exc:
            logger.warning("BaoStock 交易状态采集失败，保留已归档的日期：%s", exc)
        try:
            self._run(["-m", "cn_daily_store", "--db", str(self.daily_db), "refresh-listing-history", "--if-due"],
                      timeout=120)
        except RuntimeError as exc:
            logger.warning("终止上市档案刷新失败，保留最近一次完整版本：%s", exc)
        try:
            script = repo_root() / "scripts" / "collect-fund-delisting.py"
            self._run([str(script), "--db", str(self.daily_db), "--if-due"], timeout=120)
        except RuntimeError as exc:
            logger.warning("退市公告刷新失败，保留已归档公告：%s", exc)
        today = datetime.now(SHANGHAI).date()
        try:
            self._run(["-m", "cn_daily_store", "--db", str(self.daily_db), "capture-ended-history",
                       "--from", (today - timedelta(days=14)).isoformat(), "--through", today.isoformat()],
                      timeout=120)
        except RuntimeError as exc:
            logger.warning("摘牌股票日线补采仍有待核项，保留已归档的行情：%s", exc)
        try:
            self._run(["-m", "cn_daily_store", "--db", str(self.daily_db), "refresh-name-history", "--if-due"],
                      timeout=45)
        except RuntimeError as exc:
            logger.warning("简称变更档案刷新失败，保留最近一次完整版本：%s", exc)
        try:
            self._run(["-m", "cn_daily_store", "--db", str(self.daily_db), "refresh-sse-disclosed-names"], timeout=85)
        except RuntimeError as exc:
            logger.warning("沪市交易披露简称刷新失败，保留已归档的日期：%s", exc)

    def can_begin(self) -> bool:
        return (os.getenv("STRATEGY_HUB_FRESH_START") == "1"
                and not os.getenv("STRATEGY_HUB_REPLAY_START")
                and not os.path.lexists(self.surge_state)
                and not any(os.path.lexists(str(self.surge_db) + suffix)
                            for suffix in ("", "-wal", "-shm", "-journal")))

    def first_coverage(self, day: str) -> dict[str, Any]:
        with DailyStore(self.daily_db) as store:
            days = store.calendar(end=day)
        if len(days) <= LOOKBACK_SESSIONS or days[-1].isoformat() != day:
            return self.require_coverage(day, None)
        if day == datetime.now(SHANGHAI).date().isoformat():
            for session in days[-LOOKBACK_SESSIONS - 1:-1]:
                try:
                    self._run(["-m", "cn_daily_store", "--db", str(self.daily_db),
                               "capture-session-status", "--date", session.isoformat()], timeout=35)
                except RuntimeError as exc:
                    logger.warning("%s 前序交易状态采集失败：%s", session, exc)
        return self.require_coverage(day, days[-2].isoformat())

    def begin(self, day: str, coverage: dict[str, Any]) -> None:
        if not self.can_begin() or len(coverage.get("warmup", {})) != LOOKBACK_SESSIONS:
            raise RuntimeError("首次观察需要空目录和完整前序交易凭证")
        self.surge_db.parent.mkdir(parents=True, exist_ok=True)
        self.surge_state.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=self.surge_db.parent) as dbdir, TemporaryDirectory(dir=self.surge_state.parent) as statedir:
            db, state = Path(dbdir) / "surge.sqlite", Path(statedir) / "state.json"
            state.write_text(json.dumps(dict(spec_version=SPEC_VERSION, last_date=None, counters={}, active=[])), encoding="utf-8")
            self._run(["-m", "surge_engine", "--db", str(self.daily_db), "--output", str(db),
                       "--state", str(state), "step", "--date", day, "--warmup-as-of", coverage["warmupAsOf"]])
            staged = SubprocessRunner(daily_db=self.daily_db, surge_db=db, surge_state=state)
            staged.record_coverage(day, coverage)
            with closing(sqlite3.connect(db)) as conn, conn:
                proof = json.loads(conn.execute("SELECT value FROM meta WHERE key=?", ("warmup:" + day,)).fetchone()[0])
                if (proof["asOf"] != coverage["warmupAsOf"] or proof["days"].keys() != coverage["warmup"].keys()
                        or any(proof["days"][d]["archiveSha256"] != item["archiveSha256"]
                               or proof["days"][d]["verified"] < item["valid"] for d, item in coverage["warmup"].items())):
                    raise RuntimeError("首次观察前序交易凭证不一致")
                conn.executemany("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)",
                                 [("engine", "surge-engine"), ("spec_version", SPEC_VERSION), ("observation_start", day)])
            if not self.can_begin():
                raise RuntimeError("首次观察期间已有其他任务写入")
            os.link(state, self.surge_state)
            try:
                os.link(db, self.surge_db)
            except OSError:
                if state.samefile(self.surge_state):
                    self.surge_state.unlink()
                raise

    def step(self, day: str, *, warmup_as_of: str | None = None) -> None:
        self._run(
            [
                "-m",
                "surge_engine",
                "--db",
                str(self.daily_db),
                "--output",
                str(self.surge_db),
                "--state",
                str(self.surge_state),
                "step",
                "--date",
                day,
                *(["--warmup-as-of", warmup_as_of] if warmup_as_of else []),
            ]
        )

    def replay(self, start: str, end: str) -> None:
        # Verify the entire replay input, including its rolling-window warm-up,
        # before rebuilding. Use a staged DB and state so errors preserve the
        # live engine history and its already-issued event identifiers.
        proofs: dict[str, dict[str, Any]] = {}
        with DailyStore(self.daily_db) as store:
            sessions = store.calendar(end=end)
            start_index = next((i for i, day in enumerate(sessions) if day.isoformat() >= start), len(sessions))
            if start_index == len(sessions):
                raise RuntimeError("主升浪回放区间无交易日")
            warmup = sessions[max(0, start_index - WARMUP_DAYS):]
            for day in warmup:
                current = day.isoformat()
                proof = daily_coverage(store, current)
                if proof["status"] != "complete" and (proof["expected"] or current >= start):
                    raise RuntimeError(f"{day} 回放日线不足：{proof['valid']}/{proof['expected']}")
                if current >= start:
                    proofs[current] = proof

        self.surge_db.parent.mkdir(parents=True, exist_ok=True)
        self.surge_state.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=self.surge_db.parent, prefix="surge-replay-") as work:
            staged_db = Path(work) / "surge.sqlite"
            staged_state = Path(work) / "state.json"
            if self.surge_db.is_file():
                with closing(sqlite3.connect(self.surge_db, timeout=10)) as live, \
                     closing(sqlite3.connect(staged_db)) as staged:
                    live.backup(staged)
            self._run([
                "-m", "surge_engine", "--db", str(self.daily_db), "--output", str(staged_db),
                "--state", str(staged_state), "replay", "--start", start, "--end", end, "--no-csv",
            ])
            state_payload = staged_state.read_bytes()
            if json.loads(state_payload)["last_date"] != end:
                raise RuntimeError("主升浪回放状态日期与请求不一致")
            # Stage the state file on its destination filesystem even when a
            # custom configuration puts the SQLite DB and state on different volumes.
            with NamedTemporaryFile(dir=self.surge_state.parent, prefix="surge-state-", delete=False) as state_file:
                pending_state = Path(state_file.name)
                with staged_state.open("rb") as state_input:
                    shutil.copyfileobj(state_input, state_file)
            try:
                with closing(sqlite3.connect(staged_db)) as staged, staged:
                    row = staged.execute("SELECT value FROM meta WHERE key='last_date'").fetchone()
                    if row is None or row[0] != end:
                        raise RuntimeError("主升浪回放数据库日期与请求不一致")
                    staged.executemany(
                        "INSERT INTO meta(key,value) VALUES(?,?)",
                        [(f"coverage:{day}", json.dumps(proof)) for day, proof in proofs.items()],
                    )
                    staged.executemany(
                        "INSERT INTO meta(key,value) VALUES(?,?)",
                        [("coverage_latest", end), ("coverage_state_sha256", hashlib.sha256(state_payload).hexdigest())],
                    )
                    staged.commit()
                    with closing(sqlite3.connect(self.surge_db, timeout=10)) as live:
                        staged.backup(live)
                os.replace(pending_state, self.surge_state)
            finally:
                pending_state.unlink(missing_ok=True)


class Scheduler:
    def __init__(
        self,
        service: HubService,
        runner: EngineRunner,
        *,
        schedule: time = time(15, 35),
        retries: int = 3,
        retry_delay_seconds: float = 30.0,
        start_date: str = "2020-01-01",
        clock: Any = None,
    ) -> None:
        self.service = service
        self.runner = runner
        self.schedule = schedule
        self.retries = max(1, retries)
        self.retry_delay_seconds = retry_delay_seconds
        self.start_date = start_date
        self.clock = clock or (lambda: datetime.now(ZoneInfo("Asia/Shanghai")))
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._status = "idle"
        self._last_run: str | None = None
        self._last_success: str | None = None
        self._last_error: str | None = None
        self._attempts = 0
        self._retry_at: datetime | None = None
        self._checked_date: date | None = None
        self._names_due: datetime | None = None
        self._archive_wait: tuple[str, datetime] | None = None

    def _observe_names(self, current: datetime) -> None:
        if current.weekday() >= 5 or not 9 <= current.hour < 15:
            return
        if self._names_due and current < self._names_due:
            return
        try:
            self.runner.capture_names()
        except (RuntimeError, OSError) as exc:
            self._names_due = current + timedelta(minutes=10)
            logger.warning("交易所简称采集失败，十分钟后重试：%s", exc)
        else:
            self._names_due = (current + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)

    # -- state ------------------------------------------------------------
    def snapshot(self) -> dict[str, Any]:
        return {
            "status": self._status,
            "last_run": self._last_run,
            "last_success": self._last_success,
            "last_error": self._last_error,
            "attempts": self._attempts,
            "schedule": self.schedule.strftime("%H:%M"),
            "retries": self.retries,
        }

    def _record(self, *, status: str, day: str, error: str | None = None, attempts: int = 0) -> None:
        self._status = status
        self._last_run = day
        self._attempts = attempts
        self._last_error = error
        if status == "success":
            self._last_success = day
            self.service.alerts.set_meta("scheduler.last_success", day)
        if error is not None:
            self.service.alerts.set_meta("scheduler.last_error", error)
        self.service.alerts.set_meta("scheduler.status", status)
        self.service.alerts.set_meta("scheduler.last_run", day)

    # -- startup ----------------------------------------------------------
    def catch_up(self) -> bool:
        local = self.clock()
        self._observe_names(local)
        # Today's daily row may appear before the close. Before the schedule,
        # consider the prior completed session only.
        self._checked_date = local.date()
        prior_day = local.date() - timedelta(days=1)
        latest = self.runner.latest_trading_day(prior_day)
        if local.weekday() < 5 and local.time() >= self.schedule:
            latest = local.date().isoformat()
        if latest is None:
            self._retry_at = local + timedelta(minutes=10)
            self._record(status="failed", day="", error="交易日历为空或日线库不存在")
            return False
        if self.runner.has_state() and self.runner.verified(latest):
            try:
                self.runner.require_coverage(latest, None)
            except RuntimeError:
                pass
            else:
                self._status = "idle"
                self._last_success = latest
                return False
        return self.run_day(latest)

    # -- scheduled run ----------------------------------------------------
    def run_day(self, day: str, *, force: bool = False) -> bool:
        date.fromisoformat(day)  # validate YYYY-MM-DD
        now = self.clock()
        if self._archive_wait:
            waiting_day, until = self._archive_wait
            if (not force and day == waiting_day and now < until and isinstance(self.runner, SubprocessRunner)
                    and missing_all_names(coverage_for(self.runner.daily_db, day))):
                self._retry_at = now + timedelta(minutes=10)
                return False
            self._archive_wait = None
        last_error: str | None = None
        for attempt in range(1, self.retries + 1):
            self._status = "running"
            self._last_run = day
            self._attempts = attempt
            try:
                last = self.runner.last_calculated()
                trusted = last is not None and self.runner.has_state() and self.runner.verified(last)
                if not force and trusted and last >= day and self.runner.verified(day):
                    self.runner.require_coverage(day, None)
                    self.service.ingest_events(day)
                    self._record(status="success", day=day, attempts=attempt)
                    return True
                self.runner.update(day)
                fresh = isinstance(self.runner, SubprocessRunner) and self.runner.can_begin()
                coverage = (self.runner.first_coverage(day) if fresh else
                            self.runner.require_coverage(day, last if trusted and last < day else None))
                if coverage["status"] == "not_trading_day":
                    self._record(status="not_trading_day", day=day, attempts=attempt)
                    return True
                if fresh:
                    self.runner.begin(day, coverage)
                elif trusted and last < day:
                    self.runner.step(day, warmup_as_of=coverage.get("warmupAsOf"))
                else:
                    self.runner.replay(self.start_date, day)
                self.runner.record_coverage(day, coverage)
                written = self.service.ingest_events(day)
                logger.info("chives-strategy %s computed, %s alerts", day, written)
                self._record(status="success", day=day, attempts=attempt)
                return True
            except Exception as exc:  # noqa: BLE001 - retried then reported
                last_error = str(exc)
                logger.warning("chives-strategy %s attempt %s/%s failed: %s", day, attempt, self.retries, exc)
                if isinstance(exc, MissingSessionNames) and day < self.clock().date().isoformat():
                    self._archive_wait = (day, self.clock() + timedelta(hours=2))
                    break
                if self._stop.is_set() or (attempt < self.retries and self._stop.wait(self.retry_delay_seconds)):
                    break
        self._retry_at = self.clock() + timedelta(minutes=10)
        self._record(status="failed", day=day, error=last_error, attempts=attempt)
        return False

    def tick(self, now: datetime | None = None) -> bool:
        current = now or self.clock()
        self._observe_names(current)
        if current.weekday() >= 5 or current.time() < self.schedule:
            # A sleeping host can miss the entire post-close window without restarting.
            if self._checked_date is not None and self._checked_date != current.date():
                return self.catch_up()
            if self._status != "failed" or not self._retry_at or current < self._retry_at:
                return False
            return self.run_day(self._last_run) if self._last_run else self.catch_up()
        self._checked_date = current.date()
        day = current.date().isoformat()
        if self.service.alerts.get_meta("scheduler.last_run") == day:
            if self.service.alerts.get_meta("scheduler.status") in {"success", "not_trading_day"}:
                return False
            if self._last_run == day and self._retry_at and current < self._retry_at:
                return False
        return self.run_day(day)

    # -- thread -----------------------------------------------------------
    def start(self, poll_seconds: float = 15.0) -> None:
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, args=(poll_seconds,), name="chives-strategy-scheduler", daemon=True)
        self._thread.start()

    def _loop(self, poll_seconds: float) -> None:
        try:
            self.catch_up()
        except Exception:  # noqa: BLE001 - daemon must keep serving
            logger.exception("catch-up crashed")
        while not self._stop.wait(poll_seconds):
            try:
                self.tick()
            except Exception:  # noqa: BLE001 - keep the daemon alive
                logger.exception("scheduler tick crashed")

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self.runner.cancel()
            self._thread.join(timeout=5.0)
            self._thread = None
