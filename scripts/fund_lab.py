"""Historical research for the official fund catalogue. No permission to write accounts."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import json, hashlib, sqlite3, math
from datetime import date, timedelta
import numpy as np
from fund_history import ROOT, book, prepare, wave, sectors
from fund_history_finance import finance
from fund_lab_execution import observed, DEPTH_CAPACITY
from fund_lab_models import ResearchPanel


def load_archive(directory):
    days, codes = json.loads((directory / "axes.json").read_text(encoding="utf-8"))
    with np.load(directory / "panel.npz", allow_pickle=False) as data:
        prices = {k[6:]: data[k] for k in data if k.startswith("price_")}
        exits = {k[5:]: data[k] for k in data if k.startswith("exit_")}
        signals = {}
        with open(directory / "signals.jsonl", encoding="utf-8") as f:
            for line in f:
                k, i, rows = json.loads(line)
                signals[k, i] = [tuple(row) for row in rows]
        return (
            days,
            codes,
            data["status"],
            data["member"],
            prices,
            exits,
            signals,
            data["eligible"],
            {},
        )


def guard_archive(x, public_risk):
    # An archived signal set can be narrowed but must never invent missing selections.
    from fund_history import merge_session_risk
    days, codes, status, _, _, _, signals, eligible, _ = x
    for j, code in enumerate(codes):
        status[:, j] = merge_session_risk(status[:, j], days, code, public_risk)
    eligible &= status == 1
    for key, rows in signals.items():
        signals[key] = [row for row in rows if eligible[key[1], row[1]]]


def history(directory, daily, through, shared=None):
    archive = directory / "archive"
    axes = archive / "axes.json"
    last = json.loads(axes.read_text(encoding="utf-8"))[0][-1] if axes.exists() else ""
    if daily.is_file():
        with sqlite3.connect(daily.resolve().as_uri() + "?mode=ro", uri=True) as db:
            latest = db.execute(
                "select max(date) from bars where date<=?", (through,)
            ).fetchone()[0]
    else:
        latest = None
    public_risk = getattr(shared, "risk", None)
    if last and last <= through and (not latest or last > latest or (last == latest and public_risk is None)):
        x = load_archive(archive)
        if public_risk is not None:
            guard_archive(x, public_risk)
        return x, observed(x, archive, shared=shared)
    if not latest:
        raise ValueError("没有可用的历史日线")
    cache = daily.parent.parent
    if cache.name == "runtime":
        cache = cache.parent / "public-data" / "mechanical-cache"
    root = cache / "fundamentals"
    from research_cache import technical_panel
    risk = archive / "research-status"
    x = technical_panel(daily, latest, risk if risk.exists() else None, directory/"derived", prepare, shared)
    events = ROOT / "runtime/surge/surge.sqlite"
    if events.is_file():
        wave(x, events)
    # An incomplete financial archive must not cancel unrelated price-only studies.
    try:
        groups = sectors(x, root)
        finance(x, root, directory / "financial", groups)
    except (OSError, KeyError, ValueError, IndexError) as exc:
        print("财务数据缺失", type(exc).__name__, file=sys.stderr)
        for key in PROXY - {"sector"}:
            x[5].pop(key, None)
    return x, observed(x, archive, shared=shared)


def metrics(panel, k, h, opt, fill, lo, hi, stress=False, reserve=None):
    duration = (date.fromisoformat(hi) - date.fromisoformat(lo)).days + 1
    if duration < 365:
        raise ValueError("可用历史不足一年")

    scenario = stress if isinstance(stress, str) else ("severe" if stress else "standard")

    def execution(i, j, sell, n, op):
        px, src = fill(i, j, sell, n, op, scenario)
        return px, src

    execution.depth_ask = getattr(fill,"depth_ask",None)
    depth_match = getattr(fill,"depth_match",None)
    execution.depth_match = (lambda *args:depth_match(*args,scenario)) if depth_match else None
    execution.window_sizing = getattr(fill, "window_sizing", False)
    execution.risk = getattr(fill, "risk", None)
    execution.distributions = getattr(fill, "distributions", None)
    ledger = []
    z = book(
        h,
        k,
        start=lo,
        end=hi,
        execution=execution, execution_includes_slip=True,
        stress=stress,
        ledger=ledger,
        volatility=panel.vol,
        reserve=reserve,
        **opt,
    )
    n = z["exits"]
    exits = [row for row in ledger if row[2] != "buy"]
    if len(exits) != n or sum(row[5] > 0 for row in exits) != z["wins"]:
        raise ValueError("逐笔损益核对失败")
    return dict(
        annual=(1 + z["gain"]) ** (365.2425 / duration) - 1,
        accuracy=z["wins"] / n if n else None,
        wins=z["wins"],
        exits=n,
        drawdown=z["drawdown"],
        scenario=scenario,
        depthCapacityPct=DEPTH_CAPACITY[scenario] if depth_match else None,
        exclusions={key: z.get(key, 0) for key in ("missingBar", "missingDepth", "thinBar", "thinBook", "protection", "unverifiedAction", "unverifiedSymbols", "unverifiedSessions", "unverifiedRepeat", "lockedShares")},
        partialDepth=z.get("partialDepth",0),
        firstActionGap=z["firstActionGap"],
        proxy=z.get("unverifiedAction", 0) + z.get("missingBar", 0) + z.get("missingDepth", 0),
        rejected=z.get("overBudget", 0),
        years={y: v["gain"] for y, v in z["years"].items()},
        exitDays=len({v[-1] for v in exits}),
    )


def digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()


def catalogue():
    return json.loads((ROOT / "config/fund-research-candidates.json").read_text(encoding="utf-8"))


def baseline():
    return ["original", "original", None, None, "default", {}]


# Only parameters recoverable exactly from the native signal's score.
NATIVE = {
    "ma": ("volumeRatio", 1.5, 0.1),
    "squeeze": ("volumeRatio", 1.5, 0.1),
    "gap": ("volumeRatio", 2, 0.1),
    "nr7": ("volumeRatio", 1.3, 0.1),
    "spring": ("minimumRecovery", 0, 0.002),
    "momentum": ("entryPercentile", 0.1, -0.005),
    "lowvol": ("entryPercentile", 0.1, -0.005),
    "reversal": ("watchPercentile", 0.05, -0.005),
    "fscore": ("minimumScore", 8, 1),
    "dividend": ("entryYield", 0.05, 0.002),
    "earnings": ("minimumSue", 2, 0.1),
    "cashflow": ("minimumFcfYield", 0.07, 0.005),
    "value": ("maximumValuationPercentile", 0.1, -0.005),
}
PROXY = {"quality", "cashflow", "dividend", "value", "earnings", "fscore", "sector"}


def restrict(x, k, value):
    field, default, step = NATIVE[k]
    if (value - default) * step < 0:
        raise ValueError("不能放宽入场")

    def allowed(score):
        if k == "spring":
            return -score > value
        return score <= value if step < 0 else -score >= value

    sig = {
        key: [row for row in rows if allowed(row[0])]
        for key, rows in x[6].items()
        if key[0] == k
    }
    return (*x[:6], sig, *x[7:])


def intersect_ranked(h, current):
    # Rank scores can be volatility or forecasts. Apply entry rules by identity.
    signals = {}
    for key, rows in h[6].items():
        eligible = {row[1] for row in current[6].get(key, ())}
        signals[key] = [row for row in rows if row[1] in eligible]
    return (*h[:6], signals, *h[7:])


def improves(v, b):
    return (
        v["accuracy"] is not None
        and b["accuracy"] is not None
        and v["annual"] > b["annual"]
    )


def judge(test, base):
    recent = test["recent"]
    if not recent["exits"]:
        return "无退出样本"
    if not improves(recent, base["recent"]):
        return "后期收益未改善"
    if not improves(test["full"], base["full"]):
        return "全期收益未改善"
    if (
        min(
            test["fullStress"]["annual"],
            test["stress"]["annual"],
            test["early"]["annual"],
            test["worst"],
        )
        <= 0
    ):
        return "压力下亏损或持平"
    if not all(year["exits"] and year["annual"] > 0 for year in test["years"]):
        return "跨年样本不足或有亏损"
    return "待独立回放"


def proposal_rows(k, spec, round_no, previous):
    seeds = [spec["parameters"]] + [q["config"] for q in spec["frontier"]]
    if previous:
        seeds.append(previous)
    seen = set()
    for row in seeds:
        key = digest(row[1:])
        if key not in seen:
            seen.add(key)
            yield row
    # The previous frontier guides one-variable experiments. Preserve the original signal pool.
    row = previous or seeds[0]
    initial_count = len(seen)
    axis = (round_no - 1) % 5
    for direction in (-1, 1):
        n, l, h, t, m, opt = row
        step = 0.2 / (1 + (round_no - 1) // 5)
        if axis == 0 and t is not None:
            t = round(t + direction * step, 5)
        elif axis == 1 and opt:
            p = list(opt)[((round_no - 1) // 5) % len(opt)]
            v = opt[p]
            delta = 1 if p in ("daily", "stale", "cooldown", "cap") else v * step
            new = round(v + direction * delta, 6)
            if new <= 0 or p == "daily" and new > 10:
                continue
            opt = opt | {p: new}
        elif axis == 2:
            m = "risk" if direction < 0 else "liquid"
        elif axis == 3:
            opt = opt | {"take": round(0.04 + direction * 0.08 * step, 6)}
        else:
            opt = opt | {"daily": max(1, min(10, opt.get("daily", 3) + direction))}
        alt = [f"round-{round_no}-{direction}", l, h, t, m, opt]
        key = digest(alt[1:])
        if key not in seen:
            seen.add(key)
            yield alt
    if len(seen) == initial_count:
        # Neighbours already archived. Probe a distinct trailing-exit distance.
        for offset in range(len(seen) + 1):
            trail = round(0.04 + 0.12 * ((round_no + offset) * 0.61803398875 % 1), 8)
            alt = [f"round-{round_no}-trail", *row[1:5], row[-1] | {"trail": trail}]
            if digest(alt[1:]) not in seen:
                yield alt
                break
    if k in NATIVE:
        key, default, step = NATIVE[k]
        value = round(default + step * (1 + (round_no - 1) % 5), 6)
        if k == "fscore":
            value = 9
        yield ["native", "native", key, value, "default", {}]


def hypothesis(row):
    _, family, h, t, order, opt = row
    parts = []
    if family == "native":
        parts.append(f"收紧 {h} 至 {t}")
    elif t is not None:
        parts.append(
            f"{'交易路径' if family == 'pathmodel' else '收益'}预测 {h} 日，评分至少 {t}"
        )
    elif family == "specialist":
        parts.append(
            {
                "quiet": "低波动过滤",
                "rising": "均线向上且不过热",
                "liquidRebound": "流动性与市场回暖确认",
            }.get(h, h)
        )
    if order != "default":
        parts.append(
            {"risk": "低波动优先", "liquid": "流动性优先", "forecast": "预测分优先"}[
                order
            ]
        )
    for field, v in opt.items():
        label = {
            "daily": "每日最多买入只数",
            "sigma": "止盈波动倍数",
            "loss": "止损",
            "take": "止盈",
            "trail": "移动止盈",
            "protect": "保本触发",
            "cooldown": "冷静交易日",
            "stale": "停滞退出日",
            "cap": "持有上限",
        }[field]
        parts.append(
            label
            + " "
            + (f"{v:.2%}" if field in ("loss", "take", "trail", "protect") else str(v))
        )
    return "，".join(parts) or "原始规则"


def study_periods(start, end):
    last = date.fromisoformat(end)
    first = date.fromisoformat(start)
    split = date(last.year-2, 1, 1)
    if (split-first).days >= 365:
        years = [(f"{year}-01-01", f"{year}-12-31") for year in (last.year-2,last.year-1)]
    else:
        # Calendar years can leave only a few days before the comparison period.
        def anniversary(n):
            try:
                return last.replace(year=last.year-n)
            except ValueError:
                return date(last.year-n,2,28)
        if first <= anniversary(3)+timedelta(days=1):
            split = anniversary(2)+timedelta(days=1)
        else:
            raise ValueError("历史数据不足以独立划分前后期")
        mid = anniversary(1)
        years = [(split.isoformat(),mid.isoformat()),((mid+timedelta(days=1)).isoformat(),end)]
    return split.isoformat(),(split-timedelta(days=1)).isoformat(),years


def run_one(panel, fill, k, spec, request, coverage_start="2021-01-01"):
    x = panel.x
    end = x[0][-1]
    start = max("2021-01-01", x[0][0], coverage_start)
    split, prior, years = study_periods(start,end)
    if k not in x[5] or not any(key == k and rows for (key, i), rows in x[6].items()):
        raise ValueError("历史信号缺失")
    current = request.get("native", {})
    if current:
        if k not in NATIVE or set(current) != {NATIVE[k][0]}:
            raise ValueError("当前规则缺少对应历史执行器")
        x = restrict(x, k, current[NATIVE[k][0]])

    def measure(row):
        if row[1] == "native":
            h = restrict(x, k, row[3])
        else:
            h = panel.filtered(k, row)
            if current:
                h = intersect_ranked(h, x)

        def test(lo, hi, stress=False, reserve=None):
            return metrics(panel, k, h, row[-1], fill, lo, hi, stress, reserve)

        recent = test(split, end)
        z = dict(
            config=row,
            hypothesis=hypothesis(row),
            recent=recent,
            full=test(start, end),
            early=test(start, prior, True),
            stress=test(split, end, True),
        )
        profiles = DEPTH_CAPACITY if getattr(fill,"depth_match",None) else ("ideal","standard","conservative","severe")
        z["scenarios"] = {name:recent if name=="standard" else z["stress"] if name=="severe"
                          else test(split,end,name) for name in profiles}
        reserves = [test(split, end, True, b) for b in (0, 0.01, 0.03, 0.05, 0.10)]
        z["reserveGaps"] = sum(t["exclusions"]["unverifiedAction"] for t in reserves)
        z["worst"] = min(
            [item["annual"] for item in z["scenarios"].values()]
            + [t["annual"] for t in reserves]
        )
        z["fullStress"] = test(start, end, True)
        z["years"] = [
            test(lo, hi, True) for lo, hi in years
        ]
        z["id"] = digest([request["version"], row[1:]])[:16]
        return z

    base = measure(baseline())
    older = request.get("previous")
    previous_reason = request.get("finding")
    if older and previous_reason == "回撤增加":
        older = [
            *older[:-1],
            older[-1] | {"daily": max(1, older[-1].get("daily", 5) - 1)},
        ]
    if older and previous_reason == "无退出样本":
        older = [*older[:-1], older[-1] | {"cap": 120}]

    trials = []
    for row in proposal_rows(k, spec, request["round"], older):
        if (
            row[1] == "native"
            and current
            and (row[3] - current[row[2]]) * NATIVE[k][2] <= 0
        ):
            continue
        if row[1:] == baseline()[1:] or (
            request.get("priorThrough") == end
            and digest([request["version"], row[1:]])[:16]
            in request.get("rejected", [])
            and row != older
        ):
            continue
        z = measure(row)
        z["reason"] = judge(z, base)
        if z["reason"] == "待独立回放" and (
            k in PROXY or z["full"]["proxy"] or z["recent"]["exitDays"] < 10
        ):
            z["reason"] = "保留待补证"
        trials.append(z)

    def incomplete_events(result):
        if any(row["proxy"] for row in result["scenarios"].values()):
            return True
        return result["reserveGaps"] or any(v["exclusions"].get("unverifiedAction") for v in
                   [result["full"],result["early"],result["fullStress"],*result["years"],*result["scenarios"].values()])

    for trial in trials:
        if trial["reason"] == "待独立回放" and (incomplete_events(trial) or incomplete_events(base)):
            trial["reason"] = "保留待补证"

    def score(z):
        a = z["recent"]
        return (
            z["reason"] in ("待独立回放", "保留待补证"),
            improves(a, base["recent"]),
            0.35 * a["annual"]
            + 0.35 * z["full"]["annual"]
            + 0.3 * min(z["worst"], z["early"]["annual"])
            + 0.15 * (a["wins"] + 1) / (a["exits"] + 2)
            - 0.1 / math.sqrt(1 + a["exits"]),
        )

    best = max(trials, key=score, default=None)
    ready = next(
        (
            z
            for z in trials
            if z["reason"] == "待独立回放"
            and z["config"][1] == "native"
            and k not in PROXY
            and z["recent"]["exitDays"] >= 10
            and z["recent"]["proxy"] == 0
            and z["full"]["proxy"] == 0
        ),
        None,
    )
    return dict(
        strategy=k,
        version=request["version"],
        round=request["round"],
        through=end,
        start=start,
        split=split,
        stressPeriods=years,
        proxy=k in PROXY,
        baseline=base,
        candidates=trials,
        previousFinding=previous_reason,
        leader=best["id"] if best else None,
        proposal=ready["id"] if ready else None,
    )


def main():
    import traceback

    request = json.load(sys.stdin)
    lab = ROOT / "runtime/fund-lab"
    from opening_windows import opening_reader
    shared = opening_reader(lab.parent / "research-factors/windows", request["through"])
    try:
        start = shared.coverage_start()
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        for item in request["items"]:
            print(json.dumps(dict(id=item.get("id"),instanceId=item.get("instanceId"),strategy=item["strategy"], error="公共撮合库不可用或尚未更新至研究截止日")), flush=True)
        return
    x, fill = history(lab, Path(request["daily"]), request["through"], shared)
    gap = next((d for d in x[0] if start <= d <= request["through"] and d not in shared.risk_days), None)
    if gap:
        for item in request["items"]:
            print(json.dumps(dict(id=item.get("id"),instanceId=item.get("instanceId"),strategy=item["strategy"],error="公共开盘风险状态缺少交易日 "+gap)),flush=True)
        return
    panel = ResearchPanel(x, lab / "derived")
    specs = catalogue()
    readers = {"standard":fill}
    for item in request["items"]:
        k = item["strategy"]
        try:
            mode = item.get("executionMode","standard")
            if mode not in readers:
                readers[mode] = observed(x, lab / "archive", mode=mode, shared=shared)
            report = run_one(panel, readers[mode], k, specs[k], item, start)
            report.update(id=item.get("id"),instanceId=item.get("instanceId"),executionMode=mode)
            if mode=="depth":
                coverage=getattr(readers[mode],"depth_coverage",None)
                report["depthSource"]=coverage(report["start"],report["through"]) if coverage else None
            report["windowSource"] = {"riskHash":shared.stats.get("riskHash"),"distributionHash":shared.stats.get("distributionHash"),"schema":"opening-impact-v1", "through":shared.stats["through"],
                                      "packs":{} if mode=="depth" else shared.stats["packs"]}
            print(json.dumps(report, allow_nan=False), flush=True)
        except Exception as err:
            traceback.print_exc(file=sys.stderr)
            print(
                json.dumps(
                    dict(
                        id=item.get("id"),instanceId=item.get("instanceId"),strategy=k,
                        error=str(err)
                        if isinstance(err, ValueError)
                        else "研究执行失败",
                    )
                ),
                flush=True,
            )


if __name__ == "__main__":
    main()
