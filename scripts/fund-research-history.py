"""Two-pilot research response used by the server. Research only."""

import json
import sys
from pathlib import Path
from collections import defaultdict
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fund_history import prepare, book, blocked


def pairs(rows):
    valid = [v for v, passed in rows if v is not None]
    strict = [v for v, passed in rows if passed and v is not None]
    if not valid or not strict and any(passed for v, passed in rows):
        return None
    return float(np.mean(valid)), float(np.mean(strict)) if strict else 0.0


def study(x):
    dates, codes, status, member, a, _, signals, _, audit = x
    result = {}
    for key in ("spring", "ma"):
        years = defaultdict(list)
        miss = defaultdict(int)
        for (name, i), group in sorted(signals.items()):
            if name != key or i + 5 >= len(dates):
                continue
            rows = []
            for s, j, _, _ in group:
                passed = -s > 0.005 if key == "spring" else -s >= 1.8
                op = a["open"][i + 1, j]
                close = a["close"][i + 5, j]
                ok = (
                    status[i + 1, j] == 1
                    and not blocked(
                        codes[j], dates[i + 1], False, op, a["prev"][i + 1, j], False
                    )
                    and close > 0
                    and member[i : i + 6, j].all()
                )
                rows.append(
                    (
                        float(close / (op * a["factor"][i + 1, j]) - 1) if ok else None,
                        passed,
                    )
                )
            year = dates[i][:4]
            miss[year] += sum(v is None for v, p in rows)
            pair = pairs(rows)
            if pair:
                years[year].append((*pair, len(rows), sum(not p for _, p in rows)))
        result[key] = {
            year: dict(
                days=len(rows),
                base=float(np.mean(b)),
                candidate=float(np.mean(c)),
                signals=sum(n),
                removed=sum(r),
                missing=miss[year],
            )
            for year, rows in years.items()
            for b, c, n, r in [tuple(zip(*rows))]
        }
    portfolio = {
        k: {
            name: book(x, k, v, s)
            for name, v, s in [
                ("base", "base", False),
                ("candidate", "strict", False),
                ("baseStress", "base", True),
                ("candidateStress", "strict", True),
            ]
        }
        for k in result
    }
    return dict(
        portfolio=portfolio,
        through=dates[-1],
        start=dates[0],
        study=result,
        coverage=audit,
        approval=False,
        simulation="次日开盘、整手、费用和滑点，复权等值持有，历史简称及盘口有缺口，仅研究。",
        scope="五日毛收益，仅过滤后无信号计现金，缺失组不配对，未到期不入样。",
    )


if __name__ == "__main__":
    print(
        json.dumps(
            study(prepare(sys.argv[1], sys.argv[2], False)),
            ensure_ascii=False,
            allow_nan=False,
        )
    )
