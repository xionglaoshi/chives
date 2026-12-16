from __future__ import annotations

import sqlite3
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from chives_strategy.scheduler import Scheduler, SubprocessRunner
from cn_daily_store import DailyStore
from cn_daily_store.db import EXCHANGE_SNAPSHOT_SOURCE, connect, meta_set
from cn_daily_store.session_status import SessionStatus, SessionStatusArchive, store_archive

from .support import build_service


class FakeRunner:
    def __init__(self, *, latest: str = "2026-11-17", last: str | None = "2026-11-14") -> None:
        self.latest = latest
        self.last = last
        self.calls: list[str] = []
        self.failures = 0
        self.state = True
        self.coverage_failure = False
        self.certified = {last} if last is not None else set()

    def latest_trading_day(self, on_or_before=None) -> str | None:
        return self.latest

    def last_calculated(self) -> str | None:
        return self.last

    def has_state(self) -> bool:
        return self.state

    def cancel(self) -> None:
        pass

    def verified(self, day: str) -> bool:
        return day in self.certified

    def require_coverage(self, day: str, after: str | None) -> dict:
        if self.coverage_failure:
            raise RuntimeError(f"{day} 日线不足：0/5000")
        return {"status": "complete"}

    def record_coverage(self, day: str, coverage: dict) -> None:
        self.certified.add(day)

    def update(self, day: str | None = None) -> None:
        self.calls.append(f"update:{day}")

    def step(self, day: str, *, warmup_as_of: str | None = None) -> None:
        self.calls.append(f"step:{day}")
        if self.failures:
            self.failures -= 1
            raise RuntimeError("temporary engine failure")

    def replay(self, start: str, end: str) -> None:
        self.calls.append(f"replay:{start}:{end}")


def test_daily_update_captures_same_session_status_and_retains_other_sources_on_failure(
    databases: dict[str, Path], monkeypatch: pytest.MonkeyPatch,
) -> None:
    runner = SubprocessRunner(daily_db=databases["daily"], surge_db=databases["surge"],
                              surge_state=Path("unused-state.json"))
    calls = []

    def run(args, *, timeout=None):
        if args[:2] != ["-m", "cn_daily_store"]:
            return
        calls.append((args[4], args[5:], timeout))
        if args[4] == "capture-session-status":
            raise RuntimeError("source unavailable")

    monkeypatch.setattr(runner, "_run", run)
    runner.update("2026-12-08")
    assert calls[:3] == [
        ("update", ["--date", "2026-12-08"], None),
        ("capture-session-status", ["--date", "2026-12-08"], 35),
        ("refresh-listing-history", ["--if-due"], 120),
    ]


def test_catch_up_steps_the_latest_trading_day_and_ingests_alerts(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    runner = FakeRunner()
    scheduler = Scheduler(service, runner, retry_delay_seconds=0, clock=lambda: datetime(2026, 11, 18, 12))
    assert scheduler.catch_up() is True
    assert runner.calls == ["update:2026-11-17", "step:2026-11-17"]
    assert service.alerts_payload(0, 100)["next_id"] == 3
    assert scheduler.snapshot()["status"] == "success"


def test_run_day_does_not_restep_an_already_computed_day(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    runner = FakeRunner(last="2026-11-17")
    scheduler = Scheduler(service, runner, retry_delay_seconds=0, clock=lambda: datetime(2026, 11, 18, 12))
    assert scheduler.run_day("2026-11-17") is True
    assert runner.calls == []
    assert service.alerts_payload(0, 100)["next_id"] == 3
    assert scheduler.snapshot()["status"] == "success"


def test_catch_up_replays_when_no_state_exists(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    runner = FakeRunner(last=None)
    scheduler = Scheduler(service, runner, start_date="2020-01-01", retry_delay_seconds=0, clock=lambda: datetime(2026, 11, 18, 12))
    assert scheduler.catch_up() is True
    assert runner.calls == ["update:2026-11-17", "replay:2020-01-01:2026-11-17"]


def test_catch_up_replays_when_the_database_has_no_incremental_state(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    runner = FakeRunner(last="2026-11-14")
    runner.state = False
    scheduler = Scheduler(service, runner, start_date="2020-01-01", retry_delay_seconds=0, clock=lambda: datetime(2026, 11, 18, 12))
    assert scheduler.catch_up() is True
    assert runner.calls == ["update:2026-11-17", "replay:2020-01-01:2026-11-17"]


def test_run_day_retries_three_times_then_succeeds(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    runner = FakeRunner()
    runner.failures = 2
    scheduler = Scheduler(service, runner, retry_delay_seconds=0, clock=lambda: datetime(2026, 11, 18, 12))
    assert scheduler.run_day("2026-11-17", force=True) is True
    assert runner.calls == ["update:2026-11-17", "step:2026-11-17"] * 3
    assert scheduler.snapshot()["attempts"] == 3


def test_schedule_only_runs_on_weekdays_after_1535(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    runner = FakeRunner()
    scheduler = Scheduler(service, runner, retry_delay_seconds=0, clock=lambda: datetime(2026, 11, 18, 12))
    assert scheduler.tick(datetime(2026, 11, 17, 15, 34)) is False
    assert runner.calls == []
    assert scheduler.tick(datetime(2026, 11, 17, 15, 35)) is True
    assert runner.calls == ["update:2026-11-17", "step:2026-11-17"]


def test_legacy_stamp_and_missing_data_never_promote_success(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    service.alerts.set_meta("scheduler.last_success", "2026-11-17")
    runner = FakeRunner(last="2026-11-17")
    runner.certified.clear()
    runner.coverage_failure = True
    scheduler = Scheduler(service, runner, retry_delay_seconds=0, clock=lambda: datetime(2026, 11, 18, 12))
    assert scheduler.catch_up() is False
    assert runner.calls == ["update:2026-11-17"] * 3
    assert service.alerts_payload(0, 100)["next_id"] == 0
    assert scheduler.snapshot()["status"] == "failed"
    assert scheduler.snapshot()["last_success"] is None
    runner.coverage_failure = False
    assert scheduler.run_day("2026-11-17") is True
    assert runner.calls[-1] == "replay:2020-01-01:2026-11-17"
    assert runner.verified("2026-11-17")


def test_opening_certified_state_does_not_replay_preceding_sessions(databases: dict[str, Path]) -> None:
    day = "2026-11-17"
    state = databases["surge"].with_name("state.json")
    state.write_text('{"last_date":"2026-11-17"}')
    runner = SubprocessRunner(daily_db=databases["daily"], surge_db=databases["surge"], surge_state=state)
    runner.record_coverage(day, {"status": "complete"})
    with sqlite3.connect(databases["daily"]) as conn:
        conn.execute("DELETE FROM bars WHERE date='2026-11-16'")
    assert runner.has_state()
    assert runner.require_coverage(day, None)["status"] == "complete"
    with pytest.raises(RuntimeError, match="2026-11-16 历史日线不足"):
        runner.require_coverage(day, "2026-11-16")


def test_advancing_uses_prior_archives_without_recertifying_old_sessions(databases: dict[str, Path]) -> None:
    day = "2026-11-17"
    runner = SubprocessRunner(daily_db=databases["daily"], surge_db=databases["surge"],
                              surge_state=databases["surge"].with_name("state.json"))
    with connect(databases["daily"]) as conn:
        meta_set(conn, "securities_source", EXCHANGE_SNAPSHOT_SOURCE)
        conn.execute("UPDATE securities SET updated_at='2026-11-17T15:32:00+08:00'")
        conn.commit()
        preceding = list(conn.execute(
            "SELECT date,close FROM bars WHERE date<? ORDER BY date DESC LIMIT 10", (day,),
        ))
        for index, (session, close) in enumerate(preceding):
            close = Decimal(str(close))
            store_archive(conn, SessionStatusArchive(
                session, "2026-11-17T15:20:00.000000+08:00" if index else "2026-11-18T15:20:00.000000+08:00",
                f"{index:064x}", {"600519.SH": SessionStatus(True, False, close, close - 1)},
            ))
        with pytest.raises(RuntimeError, match="2026-11-16 历史日线不足"):
            runner.require_coverage(day, "2026-11-16")
        store_archive(conn, SessionStatusArchive(
            "2026-11-16", "2026-11-17T15:21:00.000000+08:00", "1" * 64,
            {"600519.SH": SessionStatus(True, False, Decimal(21), Decimal(20))},
        ))
    proof = runner.require_coverage(day, "2026-11-16")
    assert proof["warmup"]["2026-11-16"] == {"valid": 1, "expected": 1, "archiveSha256": "1" * 64}
    assert len(proof["warmup"]) == 10


def test_failed_day_retries_after_cooldown_then_stays_settled(databases: dict[str, Path]) -> None:
    runner = FakeRunner()
    runner.failures = 3
    now = datetime(2026, 11, 17, 16)
    scheduler = Scheduler(build_service(databases), runner, retry_delay_seconds=0, clock=lambda: now)
    assert not scheduler.tick()
    assert len(runner.calls) == 6
    now = datetime(2026, 11, 17, 16, 9)
    assert not scheduler.tick()
    assert len(runner.calls) == 6
    now = datetime(2026, 11, 17, 16, 10)
    assert scheduler.tick()
    assert not scheduler.tick()
    assert len(runner.calls) == 8


def test_wake_before_next_close_recovers_previous_session(databases: dict[str, Path]) -> None:
    runner = FakeRunner(latest="2026-11-16", last="2026-11-16")
    now = datetime(2026, 11, 17, 14)
    scheduler = Scheduler(build_service(databases), runner, retry_delay_seconds=0, clock=lambda: now)
    assert not scheduler.catch_up()
    runner.latest = "2026-11-17"
    now = datetime(2026, 11, 18, 8)
    assert scheduler.tick()
    assert not scheduler.tick()
    assert runner.calls == ["update:2026-11-17", "step:2026-11-17"]


def test_step_certifies_intermediate_sessions_only_after_final_state(databases: dict[str, Path]) -> None:
    state = databases["surge"].with_name("state.json")
    runner = SubprocessRunner(daily_db=databases["daily"], surge_db=databases["surge"], surge_state=state)
    with DailyStore(databases["daily"]) as store:
        proofs = runner._require_sessions(store, [date(2026, 11, 16)])
    coverage = {"status": "complete", "intermediate": proofs}
    state.write_text('{"last_date":"2026-11-16"}')
    with pytest.raises(RuntimeError, match="状态日期"):
        runner.record_coverage("2026-11-17", coverage)
    assert not runner.verified("2026-11-16")
    state.write_text('{"last_date":"2026-11-17"}')
    runner.record_coverage("2026-11-17", coverage)
    assert runner.verified("2026-11-16") and runner.verified("2026-11-17")
    assert not runner.verified("2026-11-13")


def test_catchup_uses_published_calendar_beyond_local_bars(databases: dict[str, Path], tmp_path, monkeypatch) -> None:
    (tmp_path / "config").mkdir()
    (tmp_path / "config/trade_calendar.json").write_text('["2026-11-17","2026-11-18","2026-11-19"]')
    monkeypatch.setattr("chives_strategy.scheduler.repo_root", lambda: tmp_path)
    runner = SubprocessRunner(daily_db=databases["daily"], surge_db=databases["surge"], surge_state=tmp_path/"state")
    assert runner.latest_trading_day(date(2026, 11, 18)) == "2026-11-18"
