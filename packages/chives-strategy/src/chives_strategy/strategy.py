"""Strategy adapters.  This release ships ``zhushenglang`` only.

Reads go to the rule engine's SQLite output (never written here) and to the
local daily store for names and the MA10 line.  All prices are forward-adjusted
and every payload is computed after the close; no future data is read.
"""

from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from cn_daily_store import DailyStore
from surge_engine.spec import DRAWDOWN_MAX, DRAWDOWN_MIN, MIN_WINDOW_BARS, WINDOW_DAYS, WindowBar, check_first_board
from surge_engine.state import FIRST_BOARD, MA10_BREAK, MA10_REPAIR, MAIN_EXIT, START

from .coverage import coverage_for

IMPORTANT_EVENTS = {"优先级一确定", "入主升浪池", "主升浪移出"}


class Strategy(Protocol):
    id: str
    name: str
    description: str

    def latest_date(self) -> str | None: ...

    def publication_verified(self, day: str) -> bool: ...

    def pools(self, day: str | None = None) -> dict[str, Any]: ...

    def round(self, code: str, day: str | None = None) -> dict[str, Any] | None: ...

    def diagnosis(self, code: str, day: str) -> dict[str, Any] | None: ...

    def events(
        self,
        start: str | None = None,
        end: str | None = None,
        kinds: list[str] | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]: ...

    def levels(self, code: str) -> dict[str, Any] | None: ...

    def annotate(self, code: str, round_id: int) -> dict[str, Any]: ...

    def event_level(self, event: str) -> str: ...


def _readonly(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        raise FileNotFoundError(f"数据库不存在：{path}")
    conn = sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def _int_or_none(value: Any) -> int | None:
    return None if value is None else int(value)


def _float_or_none(value: Any) -> float | None:
    return None if value is None else float(value)


def _condition(label: str, actual: Any, rule: str, passed: bool | None) -> dict[str, Any]:
    return {"label": label, "actual": actual, "rule": rule, "passed": passed}


def _formation(store: DailyStore, code: str, sessions: list[date]) -> list[dict[str, Any]]:
    target = sessions[-1]
    bars = store.bars(code, sessions[0], target)
    index = {session: i for i, session in enumerate(sessions)}
    window: list[WindowBar] = []
    limit_days = []
    for bar in bars:
        if bar.date >= target or bar.date not in index:
            continue
        hit = store.is_limit_up(code, bar.date)
        window.append(WindowBar(index[bar.date], bar.close, bar.low, hit))
        if hit:
            limit_days.append(bar.date.isoformat())
    raw = store.bars(code, target, target, adjust="none")
    ceiling = store.limit_up_price(code, target)
    ready = len(sessions) > WINDOW_DAYS
    formation = check_first_board(f_day_index=len(sessions) - 1, today_limit_up=True, window=window)
    reason = formation.reason
    peak = max(window, key=lambda bar: (bar.close, bar.day_index), default=None)
    peak_date = sessions[peak.day_index].isoformat() if peak else None
    usable_peak = ready and len(window) >= MIN_WINDOW_BARS and not limit_days
    drawdown = None if formation.drawdown is None else f"{formation.drawdown:.2%}"
    return [
        _condition("当日收盘涨停", raw[-1].close if raw else None,
                   f"不复权涨停价 {ceiling:.2f}" if ceiling is not None else "收盘等于当日涨停价",
                   store.is_limit_up(code, target) if raw and ceiling is not None else None),
        _condition("前十个交易日涨停", "、".join(limit_days) if limit_days else len(limit_days),
                   "无涨停", not limit_days if ready or limit_days else None),
        _condition("前十个交易日有效日线", len(window), f"至少 {MIN_WINDOW_BARS} 根",
                   len(window) >= MIN_WINDOW_BARS if ready else None),
        _condition("前十日最高收盘所在日", peak_date, "早于前一交易日",
                   reason != "max_on_last_day" if usable_peak else None),
        _condition("最高收盘后的回撤", drawdown, f"{DRAWDOWN_MIN:.0%} 至 {DRAWDOWN_MAX:.0%}",
                   reason != "drawdown_out_of_range" if ready and drawdown is not None else None),
        _condition("黄金坑收复", formation.G, "最低收盘之后有更高收盘",
                   formation.ok if ready and reason in {"ok", "low_on_last_day"} else None),
    ]


class ZhushenglangStrategy:
    id = "zhushenglang"
    name = "主升浪"
    description = "首板观察池与主升浪阶段池：收盘后按规格 v1 计算，前复权价格，不使用未来数据。"

    def __init__(self, surge_db: Path | str, daily_db: Path | str) -> None:
        self.surge_db = Path(surge_db)
        self.daily_db = Path(daily_db)

    # -- metadata ---------------------------------------------------------
    def _meta(self, key: str) -> str | None:
        with closing(_readonly(self.surge_db)) as conn:
            row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return None if row is None else str(row["value"])

    def latest_date(self) -> str | None:
        try:
            return self._meta("coverage_latest")
        except FileNotFoundError:
            return None

    def publication_verified(self, day: str) -> bool:
        try:
            return self._meta(f"coverage:{day}") is not None
        except FileNotFoundError:
            return False

    def spec_version(self) -> str | None:
        return self._meta("spec_version")

    def _name(self, code: str, day: str | None) -> str | None:
        try:
            with closing(DailyStore(self.daily_db)) as store:
                return store.name_on(code, day)
        except (FileNotFoundError, sqlite3.Error):
            return None

    # -- reads ------------------------------------------------------------
    def pools(self, day: str | None = None) -> dict[str, Any]:
        latest = self.latest_date()
        try:
            attempted = self._meta("last_date")
        except FileNotFoundError:
            attempted = None
        target = day
        if target is None:
            try:
                now = datetime.now(ZoneInfo("Asia/Shanghai"))
                cutoff = now.date() if now.time() >= time(15) else now.date() - timedelta(days=1)
                with DailyStore(self.daily_db) as store:
                    session = store.latest_trading_day(cutoff)
                target = max((value for value in (attempted, session.isoformat() if session else None)
                              if value is not None and value <= cutoff.isoformat()), default=None)
            except (FileNotFoundError, RuntimeError, sqlite3.Error):
                target = attempted
        if target is None:
            raise ValueError("策略还没有计算过任何交易日")
        coverage = coverage_for(self.daily_db, target)
        first: list[dict[str, Any]] = []
        main: list[dict[str, Any]] = []
        version = None
        try:
            version = self.spec_version()
        except FileNotFoundError:
            pass
        verified = self.publication_verified(target)
        if coverage["status"] == "not_trading_day":
            status = "非交易日"
        elif coverage["status"] != "complete":
            status = "日线不足"
        elif not verified:
            status = "待重算" if attempted is not None and target <= attempted else "尚未计算"
        else:
            status = "已计算" if target == latest else "历史"
            with closing(_readonly(self.surge_db)) as conn:
                for pool, entries in (("first", first), ("main", main)):
                    entries.extend(dict(row) for row in conn.execute(
                        "SELECT * FROM pool_snapshots WHERE pool=? AND date=? ORDER BY rank",
                        (pool, target),
                    ))
            with DailyStore(self.daily_db) as store:
                for row in first + main:
                    row["name"] = store.name_on(str(row["code"]), target)
        return {
            "strategy": self.id,
            "name": self.name,
            "description": self.description,
            "date": target,
            "latest_date": latest,
            "spec_version": version,
            "status": status,
            "coverage": coverage,
            "counts": {"first": len(first), "main": len(main)},
            "pools": {"first": first, "main": main},
        }

    def diagnosis(self, code: str, day: str) -> dict[str, Any] | None:
        with closing(_readonly(self.surge_db)) as conn, DailyStore(self.daily_db) as store:
            security = store.security(code)
            if security is None:
                return None
            sessions = store.calendar(end=day)[-WINDOW_DAYS - 1:]
            if not sessions or sessions[-1].isoformat() != day:
                raise ValueError("请选择可核实的交易日")
            coverage = conn.execute("SELECT value FROM meta WHERE key=?", (f"coverage:{day}",)).fetchone()
            verified = coverage is not None and json.loads(coverage["value"]).get("status") == "complete"
            events = [
                {"date": row["date"], "event": row["event"], "values": json.loads(row["values"])}
                for row in conn.execute(
                    'SELECT e.date,e.event,e."values" FROM events e JOIN meta m ON m.key=\'coverage:\'||e.date '
                    "WHERE e.code=? AND e.date<=? AND json_extract(m.value,'$.status')='complete' "
                    "ORDER BY e.date DESC,e.id DESC LIMIT 10",
                    (code, day),
                )
            ]
            signals = [
                {"event": row["event"], "values": json.loads(row["values"])}
                for row in conn.execute('SELECT event,"values" FROM events WHERE code=? AND date=? ORDER BY id', (code, day))
            ] if verified else []
            same_day = {item["event"]: item["values"] for item in signals}
            pools = {
                row["pool"]: dict(row) for row in conn.execute(
                    "SELECT * FROM pool_snapshots WHERE code=? AND date=?", (code, day)
                )
            } if verified else {}
            prior = conn.execute(
                "SELECT * FROM rounds WHERE code=? AND F<? ORDER BY F DESC,round_id DESC LIMIT 1", (code, day)
            ).fetchone()
            entered = prior is not None and prior["E"] is not None and prior["E"] < day
            in_main = entered and (not prior["main_out_date"] or prior["main_out_date"] >= day)
            in_first = prior is not None and prior["branch"] != "second" and (
                not prior["first_out_date"] or prior["first_out_date"] >= day
            )
            pending_branch = prior is not None and len(sessions) >= 2 and prior["F"] == sessions[-2].isoformat()
            active = bool(in_main or in_first or pending_branch) if verified else None
            stage = "双池快照待核实"
            if verified:
                if "main" in pools or (in_main and MAIN_EXIT not in same_day):
                    stage = "主升浪阶段池"
                elif "first" in pools:
                    stage = "首板观察池"
                elif FIRST_BOARD in same_day:
                    stage = "当日首板成立"
                else:
                    stage = "双池外"
            eligible = code in store.universe(day)
            formation = [
                _condition("股票范围", "已纳入" if eligible else "未纳入", "当日符合策略股票池资格", eligible),
                _condition("已有轮次", "进行中" if active else "无" if active is not None else None,
                           "无进行中的轮次才建立新轮次", None if active is None else not active),
                *_formation(store, code, sessions),
            ]
            checks: list[dict[str, Any]] = []
            observation = pools.get("first")
            breakout = same_day.get(START) if verified else None
            if breakout is not None and breakout.get("Hb") is not None:
                checks.append(_condition("当日突破", breakout.get("P_star"),
                                         f"收盘严格高于 {breakout['Hb']:.3f}", True))
            elif observation and not observation["t_star"]:
                prior_observation = conn.execute(
                    "SELECT hb FROM pool_snapshots WHERE pool='first' AND code=? AND round_id=? AND date=?",
                    (code, observation["round_id"], sessions[-2].isoformat()),
                ).fetchone() if len(sessions) >= 2 else None
                threshold = prior_observation["hb"] if prior_observation else prior["C_F"] if pending_branch else None
                close = observation["close"]
                if threshold is not None:
                    checks.append(_condition("当日突破", close, f"收盘严格高于 {threshold:.3f}",
                                             close > threshold if close is not None else None))
                checks.append(_condition("下一观察日突破线", observation["hb"],
                                         "后续收盘须严格高于当日收盘后更新的突破线", None))
                support = {"normal": "正常", "observing": "观察修复", "broken": "破位", "stopped": "结束观察"}
                for label, key in (("黄金坑 S1", "s1_status"), ("首板最低价 S2", "s2_status")):
                    status = observation[key]
                    checks.append(_condition(label, support.get(status), "按当轮支撑状态观察",
                                             status == "normal" if status else None))
            elif observation:
                checks.append(_condition("突破后确认", observation["status"], "以当轮确认状态及当日事件为准", None))
            main = pools.get("main")
            if main:
                checks.append(_condition("MA10 已跌破次数", main["ma10_count"], "第三次跌破移出", None))
                if main["ma10_obs_left"]:
                    checks.append(_condition("MA10 修复剩余交易日", main["ma10_obs_left"],
                                             "修复期内收盘严格站上 MA10，否则移出", None))
            for event, relation in ((MA10_BREAK, "低于"), (MA10_REPAIR, "高于")):
                actual = same_day.get(event)
                if actual and actual.get("ma10") is not None:
                    checks.append(_condition(event, actual.get("close"), f"收盘{relation} MA10 {actual['ma10']:.3f}", True))
            if verified and MAIN_EXIT in same_day:
                reason = same_day[MAIN_EXIT].get("reason")
                checks.append(_condition("主升浪移出", {"ma10_third": "第三次跌破", "ma10_unrepaired": "修复期届满未站回"}.get(reason, reason),
                                         "引擎当日记录", True))
            return {"code": code, "name": store.name_on(code, day) if str(security["list_date"] or "9999") <= day else code,
                    "date": day, "verified": verified, "stage": stage, "checks": checks, "formation": formation,
                    "signals": list(same_day),
                    "recentEvents": events}

    def _round_row(self, code: str, day: str | None) -> dict[str, Any] | None:
        with closing(_readonly(self.surge_db)) as conn:
            rows = [
                dict(row)
                for row in conn.execute(
                    "SELECT * FROM rounds WHERE code=? ORDER BY round_id", (code,)
                )
            ]
        if not rows:
            return None
        target = day or self.latest_date()
        if target is None:
            return rows[-1]
        candidates = [row for row in rows if str(row["F"]) <= target]
        if not candidates:
            return None
        selected = candidates[-1]
        for row in candidates:
            ends = [
                value
                for value in (row.get("main_out_date"), row.get("first_out_date"))
                if value is not None
            ]
            if ends and all(str(end) >= target for end in ends):
                selected = row
                break
        return selected

    def round(self, code: str, day: str | None = None) -> dict[str, Any] | None:
        target = day or self.latest_date()
        row = self._round_row(code, target)
        if row is None:
            return None
        round_id = int(row["round_id"])
        with closing(_readonly(self.surge_db)) as conn:
            events = [
                dict(item)
                for item in conn.execute(
                    "SELECT * FROM events WHERE code=? AND round_id=? ORDER BY date, id",
                    (code, round_id),
                )
            ]
            snapshots = [
                dict(item)
                for item in conn.execute(
                    "SELECT * FROM pool_snapshots WHERE code=? AND round_id=? ORDER BY date, pool",
                    (code, round_id),
                )
            ]
        if target:
            events = [item for item in events if item["date"] <= target]
            snapshots = [item for item in snapshots if item["date"] <= target]
        if day and day != self.latest_date():
            # The rounds table holds terminal state. Only expose facts known at this close.
            row = {key: row[key] for key in ("code", "round_id", "F", "C_F", "L_F", "G",
                                             "window_max", "window_min", "drawdown") if key in row}
            for item in snapshots:
                if item["date"] == target:
                    for source, field in (("t_star", "T_star"), ("p_star", "P_star"), ("priority", "priority"),
                                          ("priority_date", "priority_date"), ("entry_date", "E"), ("basis", "B"),
                                          ("vr", "vr"), ("ma10_count", "ma10_count")):
                        if item.get(source) is not None:
                            row[field] = item[source]
        for event in events:
            event["values"] = json.loads(str(event["values"]))
        current = [item for item in snapshots if item["date"] == target] if target else []
        return {
            "strategy": self.id,
            "name": self._name(code, target),
            "code": code,
            "date": target,
            "round": row,
            "current": current,
            "events": events,
            "snapshots": snapshots,
        }

    def events(
        self,
        start: str | None = None,
        end: str | None = None,
        kinds: list[str] | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if start:
            clauses.append("date >= ?")
            params.append(start)
        if end:
            clauses.append("date <= ?")
            params.append(end)
        if kinds:
            clauses.append("event IN (" + ",".join("?" for _ in kinds) + ")")
            params.extend(kinds)
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        params.append(int(limit))
        with closing(_readonly(self.surge_db)) as conn:
            rows = [
                dict(row)
                for row in conn.execute(
                    "SELECT * FROM events" + where + " ORDER BY date, id LIMIT ?", params
                )
            ]
        for row in rows:
            row["values"] = json.loads(str(row["values"]))
            row["level"] = self.event_level(str(row["event"]))
            row["name"] = self._name(str(row["code"]), str(row["date"]))
        return rows

    def _ma10(self, code: str, day: str) -> float | None:
        try:
            with closing(DailyStore(self.daily_db)) as store:
                bars = store.bars(code, end=day, adjust="qfq")
        except (FileNotFoundError, sqlite3.Error):
            return None
        closes = [bar.close for bar in bars[-10:]]
        if len(closes) < 10:
            return None
        return round(sum(closes) / len(closes), 4)

    def levels(self, code: str) -> dict[str, Any] | None:
        latest = self.latest_date()
        if latest is None:
            return None
        row = self._round_row(code, latest)
        if row is None:
            return None
        with closing(_readonly(self.surge_db)) as conn:
            snapshots = [
                dict(item)
                for item in conn.execute(
                    "SELECT * FROM pool_snapshots WHERE code=? AND date=? ORDER BY pool",
                    (code, latest),
                )
            ]
        main = next((item for item in snapshots if item["pool"] == "main"), None)
        first = next((item for item in snapshots if item["pool"] == "first"), None)
        snapshot = main or first or {}
        hb = first["hb"] if first is not None else None
        status = {
            "S1": (first or {}).get("s1_status"),
            "S2": (first or {}).get("s2_status"),
        }
        values = [
            {
                "key": "hb",
                "label": "突破线 Hb",
                "value": _float_or_none(hb),
                "basis": "首板日至上一交易日的最高收盘价（前复权）；收盘价严格高于它才记为启动。",
                "note": "二板直接入池时没有突破线。",
            },
            {
                "key": "p_star",
                "label": "标记价 P*",
                "value": _float_or_none(row.get("P_star")),
                "basis": "首次收盘价高于突破线当日的收盘价（前复权），之后不更新。",
                "note": "只对从首板观察池启动的轮次有值。",
            },
            {
                "key": "s1",
                "label": "支撑 S1（黄金坑低点 G）",
                "value": _float_or_none(row.get("G")),
                "basis": "首板前 10 个市场交易日的收盘最低点（前复权）。",
                "status": status["S1"],
                "note": "启动后停止支撑监控。",
            },
            {
                "key": "s2",
                "label": "支撑 S2（首板日最低价 L_F）",
                "value": _float_or_none(row.get("L_F")),
                "basis": "首板日最低价（前复权）。",
                "status": status["S2"],
                "note": "启动后停止支撑监控。",
            },
            {
                "key": "ma10",
                "label": "MA10",
                "value": self._ma10(code, latest),
                "basis": f"截至 {latest} 的最近 10 根有效 K 线前复权收盘均值；不足 10 根为 null。",
                "count": _int_or_none(snapshot.get("ma10_count")),
                "observing_days": _int_or_none(snapshot.get("ma10_obs_left")),
                "note": "主升浪池按入池后跌破 MA10 的次数与 3 日观察移出。",
            },
        ]
        return {
            "strategy": self.id,
            "name": self._name(code, latest),
            "code": code,
            "as_of": latest,
            "round": {
                "round_id": int(row["round_id"]),
                "F": row.get("F"),
                "T_star": row.get("T_star"),
                "E": row.get("E"),
                "B": _float_or_none(row.get("B")),
                "priority": row.get("priority"),
            },
            "levels": values,
            "disclaimer": "规则筛选结果，不是买卖建议。",
        }

    def annotate(self, code: str, round_id: int) -> dict[str, Any]:
        from surge_engine.annotate import annotate_round
        from surge_engine.outputs import OutputStore

        output = OutputStore(self.surge_db)
        store = DailyStore(self.daily_db)
        try:
            payload = annotate_round(
                code,
                int(round_id),
                output=output,
                store=store,
                out_dir=self.surge_db.parent / "review",
            )
        finally:
            output.close()
            store.close()
        payload["image_path"] = payload.get("html_path")
        return payload

    def event_level(self, event: str) -> str:
        return "important" if event in IMPORTANT_EVENTS else "info"
