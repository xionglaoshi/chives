"""Independent observer for local simulation. Never opens or mutates a ledger."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid

SHANGHAI = timezone(timedelta(hours=8))


def local(stamp):
    return datetime.fromtimestamp(stamp, SHANGHAI)


def phase(now, dates):
    day, hm = now.strftime("%Y-%m-%d"), now.strftime("%H:%M")
    if day not in dates:
        if now.weekday() < 5 and (not dates or day > dates[-1] or day < dates[0]):
            return "日历待核"
        return "休市"
    if "08:50" <= hm < "09:30":
        return "盘前"
    if "09:30" <= hm < "11:31":
        return "上午"
    if "11:31" <= hm < "12:55":
        return "午休"
    if "12:55" <= hm < "13:00":
        return "午后准备"
    if "13:00" <= hm < "15:00":
        return "下午"
    if "15:00" <= hm < "15:05":
        return "收盘核对"
    return "休市"


def assess(row, stage, stamp, opening_priority):
    """Return a short label and a problem, if any. Only actual observations count."""
    if row.get("blocked"):
        return "未参与", row["blocked"]
    if stage in ("盘前", "午后准备"):
        if stage == "盘前" and "checked" in row and stamp-row["checked"] > 150:
            return "待处理", "盘前调度尚未完成"
        return ("准备中", "") if row.get("preparing") else ("准备就绪", "")
    if stage == "收盘核对":
        return ("已结算" if row.get("settled") else "等待结算", "")
    now = local(stamp)
    minute = now.hour * 60 + now.minute
    start = 570 if stage == "上午" else 780
    intraday = row["minute"]
    if not intraday and opening_priority and not row["opening"]:
        return "开盘委托优先", ""
    if row.get("problem"):
        return "待处理", row["problem"]
    if intraday and minute > 897:
        return "等待收盘", ""
    if intraday and minute == 780:
        return "等待首根分钟线", ""
    observed = row.get("observed") or 0
    valid = observed <= stamp + 2 and local(observed).date() == now.date()
    last = local(observed).strftime("%H:%M") if valid else ""
    if intraday:
        # No order, position or eligible scan left => the engine samples every fifth minute.
        sparse = minute > row["lastEntry"] and not row["risk"]
        due = minute - minute % 5 if sparse else minute
        if due <= 780 and stage == "下午":
            return "等待指数核对", ""
        due_at = now.replace(hour=due // 60, minute=due % 60, second=0, microsecond=0).timestamp()
        if not valid or observed < due_at:
            previous = due_at - (300 if sparse else 60)
            if stamp - due_at < 45 and (due == start or due == 781 or valid and observed >= previous):
                return (last + " 已核对" if last else "等候行情"), ""
            return "待处理", ("指数" if sparse else "分钟") + "行情或判断未更新"
        return last + (" 指数已核对" if sparse else " 分钟已核对"), ""
    age_limit = 25 if row["opening"] and minute < 575 else 130
    elapsed = (minute - start) * 60 + now.second
    if stage == "下午" and valid and local(observed).hour < 13:
        valid = False
    if not valid or stamp - observed > age_limit:
        if elapsed < age_limit and not valid:
            return "等待盘中核对", ""
        return "待处理", "盘中核对超时"
    return last + (" 持仓已核对" if row["risk"] else " 已核对"), ""


def read_json(path, fallback):
    try:
        return json.loads(path.read_bytes())
    except (OSError, ValueError):
        return fallback


class TradingGuard:
    def __init__(self, runtime: Path):
        self.root = runtime
        self.output = runtime / "trading-guard.json"
        data = read_json(self.output, {})
        self.state = data if isinstance(data, dict) and isinstance(data.get("at"), (int, float)) else {}
        self.sleeper = None
        self.last_poll = self.last_write = 0
        self.pid = None
        self.calendar_stamp = None
        self.dates = []
        self.pending = {}
        self.last_error = 0

    def close(self):
        if self.sleeper is not None:
            if self.sleeper.poll() is None:
                self.sleeper.terminate()
                try:
                    self.sleeper.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    self.sleeper.kill()
                    self.sleeper.wait()
            self.sleeper = None

    def power(self, wanted):
        if not wanted or sys.platform != "darwin":
            self.close()
            return "已释放" if not wanted else "当前平台未启用"
        if self.sleeper is None or self.sleeper.poll() is not None:
            try:
                self.sleeper = subprocess.Popen(
                    ["/usr/bin/caffeinate", "-i", "-w", str(os.getpid())],
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except OSError:
                return "防休眠失败"
        return "防空闲休眠" if self.sleeper.poll() is None else "防休眠失败"

    def tick(self, pid, stamp=None):
        stamp = time.time() if stamp is None else stamp
        if self.pid == pid and 0 <= stamp - self.last_poll < 5:
            return False
        try:
            return self.check(pid, stamp)
        except Exception as exc:
            # A corrupt observation or unwritable runtime must never kill the supervisor.
            self.last_poll = stamp
            if stamp - self.last_error > 60:
                print("[trading-guard] 监护检查失败", type(exc).__name__, file=sys.stderr, flush=True)
                self.last_error = stamp
            return False

    def check(self, pid, stamp):
        if self.pid != pid or stamp < self.last_poll:
            self.pid, self.since = pid, stamp
            self.pending.clear()
        self.last_poll = stamp
        now = local(stamp)
        path = self.root / "trade_calendar.json"
        revision = path.stat().st_mtime_ns if path.exists() else 0
        if self.calendar_stamp != revision:
            values = read_json(path, [])
            self.dates = sorted(d for d in values if isinstance(d, str)) if isinstance(values, list) else []
            self.calendar_stamp = revision
        stage = phase(now, self.dates)
        active = stage not in ("休市", "午休", "日历待核")
        old = self.state
        data = read_json(self.root / "trading-pulse.json", {}) if active else {}
        fresh = isinstance(data, dict) and data.get("pid") == pid and 0 <= stamp - data.get("at", 0) < 30
        rows = data["accounts"] if fresh else []
        power = self.power(active and (not fresh or any(r.get("enabled") for r in rows)))
        events = list(old.get("events", []))
        labels, problems = {}, {}
        previous = old.get("problems", {})
        def record(body):
            events.append({"key": uuid.uuid4().hex, "text": now.strftime("%m-%d %H:%M ") + body})
            print("[trading-guard]", events[-1]["text"], flush=True)
        prior = old.get("at", 0)
        gap = stamp - prior
        if prior and gap > 90 and (old.get("stage") in ("上午", "下午") or
                stage in ("上午", "下午") and now.strftime("%H:%M") not in ("09:30","13:00")):
            record("监护记录中断，上次检查 " + local(prior).strftime("%m-%d %H:%M") + "。缺失时段不补造信号。")
        if not fresh and active:
            problems["service"] = "工作台无新回执"
        if power == "防休眠失败":
            problems["power"] = power
        if stage == "日历待核":
            problems["calendar"] = "交易日历未覆盖今天"
        priority = "09:30" <= now.strftime("%H:%M") < "09:35" and any(r.get("opening") and r.get("enabled") for r in rows)
        stalled = False
        for row in rows:
            key = row["id"]
            label, error = assess(row, stage, stamp, priority)
            if error == "盘前调度尚未完成" and stamp - self.since < 45:
                label, error = "调度启动中", ""
            labels[key] = {"label": error or label, "issue": bool(error)}
            if error:
                problems[key] = row["name"] + " · " + error
            if row.get("enabled") and stamp - row.get("busySince", stamp) > 240:
                problems[key] = row["name"] + " · 经营任务长时间未返回"
                labels[key] = {"label": "经营任务超时", "issue": True}
                stalled = True
        # Suppress brief provider jitter. Never claim recovery on a break.
        opened = {}
        for key, message in problems.items():
            since = self.pending.setdefault(key, stamp)
            if key in previous:
                opened[key] = previous[key]
                continue
            if stamp - since >= (25 if key == "service" else 10):
                opened[key] = message
                record(message)
        self.pending = {k: v for k, v in self.pending.items() if k in problems}
        if active and not fresh:
            opened.update(previous)
        elif stage == "午休":
            opened.update(previous)
        elif active and fresh:
            for key, message in previous.items():
                label = labels.get(key, {}).get("label", "")
                if key not in problems and (key in ("service", "power", "calendar") or
                        "已核对" in label or label in ("准备就绪", "已结算")):
                    record("已恢复 · " + message)
                elif key not in problems and key in labels:
                    opened[key] = message
        # Retain a bounded restart budget across supervisor restarts. Bad quotes,
        # paused accounts and disabled trading are never grounds to restart.
        restarts = [x for x in old.get("restarts", []) if 0 <= stamp - x < 86400]
        hung = active and ((not fresh and stamp - self.pending["service"] >= 90) or stalled)
        restart = hung and stamp - self.since >= 90 and len(restarts) < 2 and (not restarts or stamp - restarts[-1] >= 1800)
        if restart:
            restarts.append(stamp)
            record("调度长时间无响应，正在重启工作台并核对账户。")
        new = dict(at=stamp, pid=pid, stage=stage, power=power, accounts=labels, problems=opened,
                   events=events[-32:], restarts=restarts)
        if stamp - self.last_write >= (10 if active else 30) or new != {**old, "at": stamp}:
            tmp = self.output.with_suffix(".tmp")
            with tmp.open("w", encoding="utf-8") as f:
                json.dump(new, f, ensure_ascii=False)
            tmp.replace(self.output)
            self.last_write = stamp
        self.state = new
        return restart
