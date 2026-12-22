"""Compare two equity histories at the candidate's average invested share."""
import argparse
import csv
import json
from pathlib import Path

import numpy as np


def read_marks(path):
    with path.open(encoding="utf-8") as source:
        rows = list(csv.DictReader(source))
    dates = [row["date"] for row in rows]
    equity = np.array([float(row["equity"]) for row in rows])
    cash = np.array([float(row["cash"]) for row in rows])
    if (not dates or dates != sorted(set(dates)) or not np.isfinite(equity).all()
            or not np.isfinite(cash).all() or (cash < -1e-6).any()
            or (equity < cash - 1e-6).any()):
        raise ValueError(f"Invalid portfolio marks: {path}")
    return dates, equity, equity - cash


def ratio(part, total):
    return np.divide(part, total, out=np.zeros_like(total), where=total > 0).mean()


def compare(base_path, candidate_path, principal):
    dates, base, invested = read_marks(base_path)
    candidate_dates, candidate, candidate_invested = read_marks(candidate_path)
    if dates != candidate_dates:
        raise ValueError("Expected matching trading sessions")
    base_risk = ratio(invested, base)
    target = ratio(candidate_invested, candidate)
    result = dict(baseExposure=base_risk, candidateExposure=target,
                  baseGain=base[-1]/principal-1, candidateGain=candidate[-1]/principal-1)
    if target > base_risk:
        return result | {"baseAndCash": None}
    low, high = 0.0, 1.0
    for _ in range(40):
        weight = (low + high) / 2
        value = base * weight + principal * (1 - weight)
        if ratio(invested * weight, value) < target:
            low = weight
        else:
            high = weight
    weight = (low + high) / 2
    value = base * weight + principal * (1 - weight)
    peak = np.maximum.accumulate(np.r_[principal, value])[1:]
    return result | {"baseAndCash": dict(weight=weight, exposure=ratio(invested * weight, value),
                                          gain=value[-1]/principal-1,
                                          drawdown=float(np.max(1-value/peak)))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--principal", type=float, default=1e6)
    args = parser.parse_args()
    inputs = sorted(args.directory.glob("*.base.marks.csv"))
    if not inputs or not np.isfinite(args.principal) or args.principal <= 0:
        parser.error("需要有效本金和原策略净值记录")
    rows = {}
    for path in inputs:
        key = path.name.removesuffix(".base.marks.csv")
        rows[key] = compare(path, args.directory / f"{key}.candidate.marks.csv", args.principal)
    print(json.dumps(rows, indent=2, allow_nan=False))
