"""Combine independently evaluated technical rules on the same market snapshot."""
from datetime import date

import numpy as np

from fund_conditions import Conditions
from fund_mechanical import calculate as calculate_rule


def _eligible(cadence, weekly, monthly):
    return cadence == "daily" or (weekly if cadence == "weekly" else monthly)


def closes_period(calendar, index, cadence):
    if cadence == "daily":
        return True
    if index + 1 >= len(calendar):
        return False
    current, following = calendar[index:index + 2]
    if cadence == "monthly":
        return current[:7] != following[:7]
    if cadence == "weekly":
        return date.fromisoformat(current).isocalendar()[:2] != date.fromisoformat(following).isocalendar()[:2]
    raise ValueError("未知调仓周期")


def reference_session(calendar, index, cadence, valid):
    """Only a scheduled, already closed session can contribute a retained entry."""
    if not 1 <= valid <= 31:
        raise ValueError("子规则信号有效期须在 1 至 31 个交易日")
    for recent in range(index, max(-1, index - valid), -1):
        if closes_period(calendar, recent, cadence):
            return recent
    return None


def _vote(policy, parts, flags):
    count = flags.sum(axis=0)
    points = np.array([part["weight"] for part in parts]) @ flags
    mode = policy["mode"]
    if mode == "all":
        return count == len(parts), points
    if mode == "any":
        return count > 0, points
    if mode == "weighted":
        return (points >= policy["points"]) & (count >= policy["matches"]), points
    if mode != "confirmation":
        raise ValueError("未知投票规则")
    primary = next(index for index, part in enumerate(parts) if part["id"] == policy["primary"])
    return flags[primary] & (count >= policy["matches"]), points


def _inputs_known(trace, stage, *extra):
    masks = [row[0] for criterion, row in trace.entries() if criterion["stage"] == stage]
    return np.logical_and.reduce(np.broadcast_arrays(*masks, *extra))


def _append(conditions, trace, label, stages):
    for criterion, row in trace.entries():
        if criterion["stage"] in stages:
            conditions.add(dict(criterion, label=label + " · " + criterion["label"]), *row)


def calculate(spec, cadence, close, high, low, volume, *, weekly, monthly, conditions, retained=None, native=None):
    parts = spec["components"]
    observed, buys, sells, available, possible_sells = [], [], [], [], []
    metrics = {}
    for part in parts:
        if "source" in part:
            if native is None:
                raise ValueError("组合原生策略缺少共享执行器")
            watch,buy,sell,entry_known,exit_known,trace,values = native(part["source"])
            _append(conditions, trace, part["label"], ("观察", "买入", "退出"))
            observed.append(watch)
            buys.append(buy & entry_known & ~sell)
            conditions.state("买入", part["label"] + f' · 入场有效票（{part["weight"]} 分）',
                             buys[-1],entry_known & exit_known)
            sells.append(sell)
            available.append(entry_known & exit_known)
            possible_sells.append(sell | ~exit_known)
            metrics.update({part["id"] + "_" + key: value for key, value in values.items()})
            continue
        trace = Conditions()
        watch, buy, sell, rank, values = calculate_rule(
            part["rule"], part["cadence"], close, high, low, volume,
            weekly=weekly, monthly=monthly, conditions=trace,
        )
        label = part["label"]
        exit_known = _inputs_known(trace, "退出")
        entry_known = _inputs_known(trace, "买入", np.isfinite(rank))
        if retained is None or "validSessions" not in part:
            _append(conditions, trace, label, ("观察", "买入", "退出"))
        else:
            _append(conditions, trace, label, ("观察", "退出"))
            reference = retained(part["cadence"], part["validSessions"])
            if reference is None:
                buy = np.zeros_like(buy)
                entry_known = np.ones_like(buy)
                conditions.state("买入", label + " · 有效期内无已收盘调仓信号", False)
            else:
                signal_day, age, windows, admitted, scope_known = reference
                history = Conditions()
                _, buy, _, prior_rank, _ = calculate_rule(
                    part["rule"], "daily", *windows, weekly=False, monthly=False, conditions=history,
                )
                price_known = _inputs_known(history, "买入", np.isfinite(prior_rank), np.isfinite(windows[0][:, -1]))
                entry_known = scope_known & (~admitted | price_known)
                buy &= admitted & entry_known
                conditions.compare("买入", label + " · 距信号日 " + signal_day + " 的交易日数",
                                   age, "lt", part["validSessions"])
                conditions.state("买入", label + " · 信号日股票池资格", admitted, scope_known)
                _append(conditions, history, label + " · " + signal_day, ("买入",))
        observed.append(watch)
        buys.append(buy & ~sell)
        conditions.state("买入", label + f' · 入场有效票（{part["weight"]} 分）',buys[-1],entry_known & exit_known)
        sells.append(sell)
        available.append(entry_known & exit_known)
        possible_sells.append(sell | ~exit_known)
        metrics.update({part["id"] + "_" + key: value for key, value in values.items()})
    # A held lot may add another exit vote (stop, age, entry price) at settlement.
    for index, flag in enumerate(sells):
        metrics["__exit_" + str(index)] = flag
    buy, points = _vote(spec["buy"], parts, np.asarray(buys))
    sell, exit_points = _vote(spec["sell"], parts, np.asarray(sells))
    possible_sell, _ = _vote(spec["sell"], parts, np.asarray(possible_sells))
    for index, part in enumerate(parts):
        if part["id"] in spec["veto"]:
            sell |= sells[index]
            possible_sell |= possible_sells[index]
    filing = next((i for i,part in enumerate(parts) if part.get("source",{}).get("executor")=="earnings"),None)
    if filing is not None:
        independent=np.asarray(sells).copy()
        independent[filing]=False
        exit_without_filing,_=_vote(spec["sell"],parts,independent)
        for index,part in enumerate(parts):
            if part["id"] in spec["veto"]:
                exit_without_filing |= independent[index]
        metrics.update(composite_exit_without_filing=exit_without_filing,
                       composite_filing_buy=buys[filing])
    ready = _eligible(cadence, weekly, monthly)
    known = np.logical_and.reduce(available)
    conditions.state("买入", "复合规则调仓周期", ready)
    conditions.state("买入", "子规则证据完整", known)
    conditions.state("买入", "复合规则通过且无退出信号", buy & ~sell & known & ready, known)
    conditions.state("退出", "复合退出或强制否决", sell, sell | ~possible_sell)
    metrics.update(composite_buy_points=points, composite_exit_points=exit_points)
    return np.logical_or.reduce(observed), buy & known & ready & ~sell, sell, points, metrics
