"""Replay synthetic daily-bar cases through the production rule evaluators."""
import json
import sys

import numpy as np

from fund_composite import calculate as composite, closes_period, reference_session
from fund_conditions import Conditions
from fund_mechanical import calculate as mechanical


def evaluate(strategy, sample):
    neutral = [sample["base"]] * 252
    history = neutral + [row if row is not None else [None] * 4 for row in sample["tail"]]
    columns = np.array(history, dtype=np.float64).T[:, None, :]
    trace = Conditions()
    calendar = sample.get("calendar")
    today = len(sample["tail"]) - 1
    weekly = closes_period(calendar, today, "weekly") if calendar else sample["weekEnd"]
    monthly = closes_period(calendar, today, "monthly") if calendar else sample["monthEnd"]
    clock = {"weekly": weekly, "monthly": monthly, "conditions": trace}
    retained_rows = []

    def retained(cadence, valid):
        index = reference_session(calendar, today, cadence, valid)
        row = {"cadence": cadence, "validSessions": valid}
        retained_rows.append(row)
        if index is None:
            return None
        eligible = sample["referenceEligibility"][index] if "referenceEligibility" in sample else True
        row.update(date=calendar[index], age=today-index, eligible=eligible)
        windows = columns[:, :, index:index+253]
        return row["date"], row["age"], windows, np.array([eligible is True]), np.array([eligible is not None])

    if "mechanical" in strategy:
        watch, buy, sell, rank, _ = mechanical(strategy["mechanical"], strategy["cadence"], *columns[:, :, -253:], **clock)
    else:
        watch, buy, sell, rank, _ = composite(strategy["composite"], strategy["cadence"], *columns[:, :, -253:],
                                                retained=retained if calendar else None, **clock)
    observed, enters, exits = bool(watch[0]), bool(buy[0] and not sell[0]), bool(sell[0])
    missing = not np.isfinite(columns[0, 0, -1]) or not np.isfinite(rank[0]) or any(
        criterion["stage"] == "买入" and not bool(np.ravel(result[0])[0])
        for criterion, result in trace.entries()
    )
    enters = enters and not missing
    kind = sample["kind"]
    passed = {
        "entry": enters,
        "skip": not enters and not exits and not missing,
        "exit": exits and not enters,
        "missing": missing and not enters,
    }[kind]
    result = {"kind": kind, "observe": observed, "entry": enters, "exit": exits,
              "missingEntryInput": bool(missing), "passed": passed}
    if retained_rows:
        result["retained"] = retained_rows
    return result


if __name__ == "__main__":
    data = json.load(sys.stdin)
    print(json.dumps([evaluate(data["strategy"], case) for case in data["cases"]["scenarios"]]))
