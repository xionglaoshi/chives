"""Evaluate catalogued daily-bar rules on the scanner's shared, as-of price matrix."""
import numpy as np

from fund_conditions import OPERATORS


def metric_series(definitions, close, high, low, volume):
    def series(metric):
        kind = metric["kind"]
        lag = metric.get("lag", 0)
        columns = close.shape[1]
        if type(lag) is not int or not 0 <= lag <= 30:
            raise ValueError("技术指标偏移须在 0 至 30 个交易日")
        end = columns - lag
        if kind == "close":
            return close[:, end - 1]
        length = metric["sessions"]
        if type(length) is not int or not 1 <= length <= 252 - lag:
            raise ValueError("技术指标须在 252 个交易日内")
        if kind == "sma":
            return close[:, end-length:end].mean(axis=1)
        if kind == "prior_high":
            return high[:, end-length-1:end-1].max(axis=1)
        if kind == "prior_low":
            return low[:, end-length-1:end-1].min(axis=1)
        with np.errstate(divide="ignore", invalid="ignore"):
            if kind == "volume_ratio":
                return volume[:, end-1] / volume[:, end-length-1:end-1].mean(axis=1)
            if kind == "return":
                return close[:, end-1] / close[:, end-length-1] - 1
        raise ValueError("未登记的技术指标: " + kind)

    return {name: series(metric) for name, metric in definitions.items()}


def calculate(rule, cadence, close, high, low, volume, *, weekly, monthly, conditions=None, metric_labels=None):
    metrics = metric_series(rule["metrics"], close, high, low, volume)

    def flags(group):
        checks = []
        stage = {"observe": "观察", "buy": "买入", "sell": "退出"}[group]
        labels = metric_labels or {}
        for rule_row in rule[group]:
            metric = rule_row["left"]
            left = metrics[metric]
            value = rule_row["right"]
            right = metrics[value] if isinstance(value, str) else float(value)
            multiplier = rule_row.get("multiplier", 1)
            right = right * multiplier
            if conditions is None:
                checks.append(np.isfinite(left) & np.isfinite(right) & OPERATORS[rule_row["op"]](left, right))
            else:
                label = labels.get(metric, metric)
                if isinstance(value, str):
                    label += " 对照 " + labels.get(value, value) + (f" × {multiplier:g}" if multiplier != 1 else "")
                checks.append(conditions.compare(stage, label, left, rule_row["op"], right))
        if not checks:
            raise ValueError(group + " 必须定义至少一项比较")
        return np.logical_and.reduce(checks)

    if cadence not in ("daily", "weekly", "monthly"):
        raise ValueError("普通技术策略只支持日、周或月调仓")
    ready = cadence == "daily" or cadence == "weekly" and weekly or cadence == "monthly" and monthly
    if conditions is not None and cadence != "daily":
        conditions.state("买入", "日历确认月末调仓" if cadence == "monthly" else "日历确认周末调仓", ready)
    rank = metrics[rule["rank"]["metric"]]
    order = rule["rank"]["order"]
    if order not in ("ascending", "descending"):
        raise ValueError("排序方向无效")
    score = -rank if order == "ascending" else rank
    return flags("observe"), flags("buy") & np.isfinite(rank) & ready, flags("sell"), score, metrics
