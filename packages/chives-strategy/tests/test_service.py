from __future__ import annotations

import json
from pathlib import Path

from chives_strategy.db import AlertStore
from chives_strategy.service import StrategyNotFound

from .support import build_service


def test_pools_and_round_use_engine_rows_and_daily_names(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    pools = service.pools("zhushenglang")
    assert pools["date"] == "2026-11-17"
    assert pools["status"] == "已计算"
    assert pools["counts"] == {"first": 1, "main": 1}
    assert pools["pools"]["first"][0]["name"] == "贵州茅台"
    assert pools["pools"]["first"][0]["priority"] == "p1"
    assert pools["pools"]["main"][0]["gain"] == 0.63

    detail = service.round("zhushenglang", "600519.SH")
    assert detail is not None
    assert detail["round"]["round_id"] == 1
    assert [event["event"] for event in detail["events"]] == ["启动", "优先级一确定", "MA10跌破"]
    assert detail["events"][0]["values"]["P_star"] == 13.5


def test_diagnosis_uses_engine_breakout_and_exact_as_of_date(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    report = service.diagnosis("zhushenglang", "600519.SH", "2026-11-17")
    assert report is not None and report["verified"]
    assert report["stage"] == "主升浪阶段池"
    assert report["signals"] == ["启动", "优先级一确定", "MA10跌破"]
    checks = {check["label"]: check for check in report["checks"] + report["formation"]}
    assert checks["当日突破"] == {"label": "当日突破", "actual": 13.5,
                                 "rule": "收盘严格高于 13.200", "passed": True}
    assert checks["当日收盘涨停"]["actual"] == 22.0
    assert not checks["当日收盘涨停"]["passed"]
    assert checks["前十个交易日有效日线"]["actual"] == 10
    assert checks["已有轮次"]["passed"] is False

    earlier = service.diagnosis("zhushenglang", "600519.SH", "2026-11-16")
    assert earlier is not None and not earlier["verified"]
    assert earlier["stage"] == "双池快照待核实"
    assert earlier["recentEvents"] == earlier["signals"] == []

    assert service.diagnosis("zhushenglang", "999999.SH", "2026-11-17") is None


def test_events_filter_and_levels(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    events = service.events("zhushenglang", start="2026-11-05", kinds=["优先级一确定"])
    assert events["count"] == 1
    assert events["events"][0]["level"] == "important"

    levels = service.levels("zhushenglang", "600519.SH")
    assert levels is not None
    by_key = {item["key"]: item for item in levels["levels"]}
    assert by_key["hb"]["value"] == 13.2
    assert by_key["p_star"]["value"] == 13.5
    assert by_key["s1"]["value"] == 10.2
    assert by_key["s2"]["value"] == 10.5
    assert by_key["ma10"]["value"] == 17.5
    assert "不是买卖建议" in levels["disclaimer"]


def test_unknown_strategy_is_a_typed_error(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    try:
        service.get("nope")
    except StrategyNotFound as exc:
        assert exc.strategy_id == "nope"
    else:  # pragma: no cover - assertion helper
        raise AssertionError("expected StrategyNotFound")


def test_same_event_name_twice_on_one_day_is_kept_by_source_event_id(tmp_path: Path) -> None:
    store = AlertStore(tmp_path / "alerts.sqlite")
    for event_id in (11, 12):
        store.add(
            strategy_id="zhushenglang",
            code="600519.SH",
            name="贵州茅台",
            round_id=1,
            event="支撑跌破",
            event_date="2026-11-17",
            level="info",
            rule_id="zhushenglang:支撑跌破",
            title="S1/S2",
            detail=f'{"S1" if event_id == 11 else "S2"}',
            created_at="2026-11-17T15:35:00+08:00",
            source_event_id=event_id,
        )
    rows = store.list(0, 10)
    assert len(rows) == 2
    assert [row["source_event_id"] for row in rows] == [11, 12]


def test_ingest_events_marks_important_and_info_with_cursor(databases: dict[str, Path]) -> None:
    service = build_service(databases)
    assert service.ingest_events("2026-11-17") == 3
    assert service.ingest_events("2026-11-17") == 0

    first = service.alerts_payload(0, 100)
    assert first["ok"] is True
    assert first["next_id"] == 3
    levels = {item["event"]: item["level"] for item in first["alerts"]}
    assert levels == {"优先级一确定": "important", "启动": "info", "MA10跌破": "info"}
    assert all(item["created_at"] for item in first["alerts"])
    assert json.loads(first["alerts"][0]["detail"])["strategy_id"] == "zhushenglang"

    later = service.alerts_payload(2, 100)
    assert len(later["alerts"]) == 1
    assert later["alerts"][0]["event"] == "MA10跌破"


def test_pools_separates_empty_signal_from_unusable_daily_bars(databases: dict[str, Path]) -> None:
    import sqlite3

    service = build_service(databases)
    with sqlite3.connect(databases["surge"]) as conn:
        conn.execute("DELETE FROM pool_snapshots")
    result = service.pools("zhushenglang")
    assert result["status"] == "已计算"
    assert result["coverage"]["valid"] == result["coverage"]["expected"] == 1
    assert result["counts"] == {"first": 0, "main": 0}
    with sqlite3.connect(databases["daily"]) as conn:
        conn.execute(
            "INSERT INTO securities(code,name,board,list_date,updated_at) "
            "VALUES('600000.SH','浦发银行','sh_main','1999-11-10','2026-11-17')"
        )
    result = service.pools("zhushenglang")
    assert result["status"] == "日线不足"
    assert result["coverage"]["status"] == "partial"
    assert result["coverage"]["valid"] == 1 and result["coverage"]["expected"] == 2
    with sqlite3.connect(databases["daily"]) as conn:
        conn.execute("DELETE FROM bars WHERE date='2026-11-17'")
    result = service.pools("zhushenglang")
    assert result["status"] == "日线不足"
    assert result["coverage"]["valid"] == 0 and result["coverage"]["expected"] == 2

def test_default_pools_reports_latest_known_session_before_legacy_results(databases: dict[str, Path]) -> None:
    import sqlite3

    service = build_service(databases)
    with sqlite3.connect(databases["daily"]) as conn:
        conn.execute("INSERT INTO calendar(date) VALUES('2026-11-18')")
    latest = service.pools("zhushenglang")
    assert latest["date"] == "2026-11-18"
    assert latest["latest_date"] == "2026-11-17"
    assert latest["status"] == "日线不足"
    assert service.pools("zhushenglang", "2026-11-17")["status"] == "已计算"


def test_alert_cursor_advances_without_publishing_uncertified_legacy_rows(databases: dict[str, Path]) -> None:
    import sqlite3

    service = build_service(databases)
    assert service.ingest_events("2026-11-17") == 3
    with sqlite3.connect(databases["surge"]) as conn:
        conn.execute("DELETE FROM meta WHERE key='coverage:2026-11-17'")
    payload = service.alerts_payload(0, 100)
    assert payload["next_id"] == 3 and payload["alerts"] == []
    assert service.pools("zhushenglang")["status"] == "待重算"


def test_historical_round_hides_later_events_and_final_state(databases: dict[str, Path]) -> None:
    detail = build_service(databases).round("zhushenglang", "600519.SH", "2026-11-02")
    assert detail is not None
    assert not detail["events"] and not detail["snapshots"]
    assert "T_star" not in detail["round"] and "ma10_count" not in detail["round"]
