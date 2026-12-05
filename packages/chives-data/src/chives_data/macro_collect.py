"""Macro collector: fetches the structured indicators and appends them to the observation store.

The gateway daemon runs `MacroScheduler` in a background thread; the same collector is
available from the command line for one-off runs:

    python -m chives_data.macro_collect --once all
    python -m chives_data.macro_collect --once yield_curve
"""

from __future__ import annotations

import argparse
import logging
import sys
import threading
import time
from datetime import datetime, time as dtime
from typing import Any, Callable

from . import config
from . import macro_pboc, macro_policy, macro_safe, macro_stats
from .macro_indicators import SPECS, Spec
from .macro_store import MacroStore, RunState
from .transport import HostGovernor

logger = logging.getLogger(__name__)

#: background jobs besides the indicators: name -> minimum seconds between successful runs
JOBS: dict[str, float] = {macro_policy.CALENDAR_JOB: 24 * 3600.0, macro_policy.POLICY_JOB: 3 * 3600.0}

Fetcher = Callable[[Spec, dict[str, Any]], list[dict[str, Any]]]


class CollectError(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def akshare_fetcher(governor: HostGovernor) -> Fetcher:
    """Fetcher that runs the AKShare call through the shared host governor."""

    def fetch(spec: Spec, kwargs: dict[str, Any]) -> list[dict[str, Any]]:
        import akshare as ak

        fn = getattr(ak, spec.func)
        frame = governor.run_external(spec.host, lambda: fn(**kwargs), timeout=config.AKSHARE_TIMEOUT * 2)
        if frame is None or getattr(frame, "empty", False):
            return []
        to_dict = getattr(frame, "to_dict", None)
        return list(to_dict(orient="records")) if to_dict else []

    return fetch


def http_getter(governor: HostGovernor) -> Callable[[str, str], str]:
    """Page fetcher for sources read directly over HTTP, through the shared host governor."""

    def get(host: str, path: str) -> str:
        return governor.request(host, path)

    return get


def _parse_time(text: str) -> dtime:
    hour, minute = text.split(":")
    return dtime(int(hour), int(minute))


def _dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def is_due(spec: Spec, state: RunState | None, now: datetime) -> bool:
    """Whether the collector should fetch this indicator now."""
    last_attempt = _dt(state.last_attempt_at) if state else None
    last_success = _dt(state.last_success_at) if state else None
    failed_last = bool(state and state.last_status not in (None, "ok"))
    if failed_last and last_attempt and (now - last_attempt).total_seconds() < config.MACRO_RETRY_AFTER_FAILURE_SECONDS:
        return False
    if last_success is None:
        return True
    if spec.frequency == "日":
        if now.weekday() >= 5:
            return False
        if (now - last_success).total_seconds() > 26 * 3600:
            return True
        for text in config.MACRO_DAILY_TIMES:
            slot = datetime.combine(now.date(), _parse_time(text), tzinfo=now.tzinfo)
            if now >= slot and last_success < slot:
                return True
        return False
    return (now - last_success).total_seconds() >= config.MACRO_POLL_INTERVAL_SECONDS


class MacroCollector:
    def __init__(
        self,
        store: MacroStore,
        fetcher: Fetcher,
        *,
        now: Callable[[], datetime] | None = None,
        http: Callable[[str, str], str] | None = None,
    ) -> None:
        self.store = store
        self.fetcher = fetcher
        self.http = http
        self.now = now or (lambda: datetime.now(config.CN_TZ))
        self._lock = threading.Lock()

    def collect(self, indicator_id: str) -> dict[str, Any]:
        """Fetch, parse and store one indicator. Never raises; the outcome is recorded in the store."""
        spec = SPECS[indicator_id]
        with self._lock:
            started = self.now()
            try:
                backfill = not self.store.has_rows(indicator_id)
                if spec.custom:
                    return self._finish(indicator_id, started, backfill, self._collect_official(spec.custom, started))
                kwargs = spec.args(started.date(), backfill)
                records = self.fetcher(spec, kwargs)
                if not records:
                    raise CollectError("empty_response")
                observations = spec.parse(records)
                if not observations:
                    raise CollectError("parse_error")
                counts = self.store.put_observations(
                    indicator_id, spec.frequency, observations, observed_at=started
                )
                return self._finish(indicator_id, started, backfill, counts)
            except Exception as exc:  # noqa: BLE001 - every failure is recorded, never raised to the loop
                code = exc.code if isinstance(exc, CollectError) else getattr(exc, "code", type(exc).__name__)
                logger.warning("macro collect %s failed: %s", indicator_id, code)
                self.store.record_run(indicator_id, now=started, ok=False, error=str(code))
                return {"indicator": indicator_id, "ok": False, "error": str(code)}

    def _collect_official(self, name: str, started: datetime) -> dict[str, int]:
        """Sources read as web pages: each has its own discovery and parser, all report failures by code."""
        if self.http is None:
            raise CollectError("no_http_fetcher")
        try:
            if name == "pboc":
                return macro_pboc.collect(self.store, self.http, now=started)
            if name in macro_safe.KINDS:
                return macro_safe.collect(name, self.store, self.http, now=started)
            return macro_stats.collect(name, self.store, self.http, now=started)
        except (macro_pboc.PbocParseError, macro_stats.StatsParseError, macro_safe.SafeParseError) as exc:
            raise CollectError(exc.code) from None

    def _finish(self, indicator_id: str, started: datetime, backfill: bool, counts: dict[str, int]) -> dict[str, Any]:
        self.store.record_run(indicator_id, now=started, ok=True, rows=counts["inserted"] + counts["revised"])
        return {"indicator": indicator_id, "ok": True, **counts, "backfill": backfill}

    def collect_job(self, name: str) -> dict[str, Any]:
        """Release calendar or policy lists; recorded in the store like an indicator run, never raises."""
        with self._lock:
            started = self.now()
            try:
                if self.http is None:
                    raise CollectError("no_http_fetcher")
                if name == macro_policy.CALENDAR_JOB:
                    result: dict[str, Any] = {"entries": macro_policy.collect_calendar(self.store, self.http, now=started)}
                else:
                    result = macro_policy.collect_policy(self.store, self.http, now=started)
                self.store.record_run(name, now=started, ok=True, rows=sum(v for k, v in result.items() if k != "_errors"))
                return {"indicator": name, "ok": True, **result}
            except Exception as exc:  # noqa: BLE001 - recorded, never raised to the loop
                code = getattr(exc, "code", type(exc).__name__)
                logger.warning("macro job %s failed: %s", name, code)
                self.store.record_run(name, now=started, ok=False, error=str(code))
                return {"indicator": name, "ok": False, "error": str(code)}

    def due_jobs(self) -> list[str]:
        now = self.now()
        states = self.store.run_states()
        due = []
        for name, interval in JOBS.items():
            state = states.get(name)
            last_attempt = _dt(state.last_attempt_at) if state else None
            last_success = _dt(state.last_success_at) if state else None
            if state and state.last_status not in (None, "ok") and last_attempt and \
                    (now - last_attempt).total_seconds() < config.MACRO_RETRY_AFTER_FAILURE_SECONDS:
                continue
            if last_success is None or (now - last_success).total_seconds() >= interval:
                due.append(name)
        return due

    def due_indicators(self) -> list[str]:
        now = self.now()
        states = self.store.run_states()
        return [key for key, spec in SPECS.items() if is_due(spec, states.get(key), now)]

    def run_due(self, *, gap: float = config.MACRO_GAP_BETWEEN_INDICATORS_SECONDS, stop: threading.Event | None = None) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for key in self.due_indicators():
            if stop is not None and stop.is_set():
                break
            results.append(self.collect(key))
            if stop is not None:
                stop.wait(gap)
            else:
                time.sleep(gap)
        for name in self.due_jobs():
            if stop is not None and stop.is_set():
                break
            results.append(self.collect_job(name))
        return results


class MacroScheduler:
    """Background thread that calls `run_due` once a minute."""

    def __init__(self, collector: MacroCollector, *, tick: float = config.MACRO_TICK_SECONDS) -> None:
        self.collector = collector
        self.tick = tick
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> "MacroScheduler":
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, name="cn-market-macro-collector", daemon=True)
            self._thread.start()
        return self

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5.0)

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.collector.run_due(stop=self._stop)
            except Exception:  # noqa: BLE001 - the loop must survive anything
                logger.exception("macro collector tick failed")
            self._stop.wait(self.tick)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="macro_collect", description="One-off macro collection")
    parser.add_argument("--once", required=True, help="indicator id or 'all'")
    parser.add_argument("--db", default=None, help="observation store path (default: CN_MACRO_STORE_DB or runtime/marketdata/macro.sqlite)")
    parsed = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    governor = HostGovernor()
    collector = MacroCollector(MacroStore(parsed.db), akshare_fetcher(governor), http=http_getter(governor))
    keys = [*SPECS, *JOBS] if parsed.once == "all" else [parsed.once]
    unknown = [key for key in keys if key not in SPECS and key not in JOBS]
    if unknown:
        print(f"unknown indicator: {unknown[0]}; choose from {', '.join([*SPECS, *JOBS])}", file=sys.stderr)
        return 2
    failed = 0
    for key in keys:
        result = collector.collect_job(key) if key in JOBS else collector.collect(key)
        print(result)
        failed += 0 if result["ok"] else 1
        time.sleep(config.MACRO_GAP_BETWEEN_INDICATORS_SECONDS)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
