"""Compare archived buy signals with historical candidate filters."""
import argparse
import json
import pickle
import numpy as np
from pathlib import Path

from fund_candidates import filters

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("evidence", type=Path)
parser.add_argument("history", type=Path, help="Trusted local fund_history.prepare result")
args = parser.parse_args()
evidence = json.loads(args.evidence.read_text(encoding="utf-8"))
with args.history.open("rb") as source:
    days, codes, status, _, prices, _, _, eligible, _ = pickle.load(source)
positions = {day: i for i, day in enumerate(days)}
symbols = {code: j for j, code in enumerate(codes)}
masks = filters(prices, eligible)
def available(variant, i, j):
    if status[i, j] != 1:
        return False
    if variant == "breadth":
        return bool((eligible[i] & np.isfinite(prices["ma60"][i])).any())
    if variant == "cool":
        return np.isfinite(prices["close"][i, j]) and np.isfinite(prices["ma20"][i, j])
    window = {"calm": 21, "persist": 5, "stable": 2}[variant]
    if i + 1 < window:
        return False
    rows = slice(i + 1 - window, i + 1)
    return np.isfinite(prices["close"][rows, j]).all() and (
        variant != "persist" or np.isfinite(prices["ma60"][rows, j]).all())


for fund in evidence["funds"]:
    mask = masks[fund["candidate"]]
    for row in fund["sessions"]:
        if fund["strategy"] == "earnings":
            board = row.get("ledgerOpeningBoard")
            if board and not board["reference"] < row["day"]:
                raise ValueError("盘前指标参考日必须早于交易日")
        else:
            board = row.get("close") if row.get("hasCloseCoverage") else None
        reference = board["reference"] if board and fund["strategy"] == "earnings" else row["day"]
        i = positions.get(reference)
        if board is None or i is None or row["day"] <= evidence["cutoff"]:
            row["comparison"] = "input_pending"
            continue
        kept, removed, unavailable = [], [], []
        for code in board["signalCodes"]:
            j = symbols.get(code)
            reference_price = board.get("valuation", {}).get(code)
            agrees = (
                j is not None and reference_price is not None
                and None not in reference_price
                and np.isclose(prices["factor"][i, j], reference_price[1], rtol=1e-6)
                and np.isclose(prices["close"][i, j],
                               reference_price[0] * reference_price[1], rtol=1e-6)
            )
            if not agrees or not available(fund["candidate"], i, j):
                unavailable.append(code)
            elif mask[i, j]:
                kept.append(code)
            else:
                removed.append(code)
        row["indicatorDay"] = reference
        row["comparison"] = dict(kept=kept, removed=removed, unavailable=unavailable)
print(json.dumps(evidence, ensure_ascii=False, indent=2))
