"""Export reviewed historical simulations. Read-only with respect to fund accounts."""
import argparse
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LABELS = {
    "stable": "信号日涨跌幅绝对值≤4%",
    "calm": "20日波动率≤3%",
    "breadth": "至少半数合格股站上60日线",
    "cool": "收盘不超过20日均线的1.08倍",
    "persist": "连续5日收盘高于60日线",
}
PROXY = {"quality", "cashflow", "dividend", "earnings", "fscore", "value"}


def count(file, result, through):
    wins = exits = entries = 0
    with file.open(encoding="utf-8") as source:
        for day, code, side, price, cash, amount, opened in csv.reader(source):
            if not code or not opened <= day <= through or not float(price) > 0:
                raise ValueError(f"Invalid trade in {file}")
            if side == "buy":
                entries += 1
            else:
                exits += 1
                wins += float(amount) > 0
    for key, value in (("entries", entries), ("exits", exits), ("wins", wins)):
        if value != result.get(key, 0):
            raise ValueError(f"{file}: {key} disagrees with simulation")
    return dict(wins=wins, exits=exits, percent=round(100*wins/exits, 2) if exits else None)


def export(directory, through):
    ledger = {}
    for spec in json.loads((ROOT / "config/fund-strategies.json").read_text(encoding="utf-8")):
        key, bot = spec["id"], spec["botId"]
        snapshot = json.loads((directory / f"{key}.snapshot").read_text(encoding="utf-8"))
        if snapshot.get("backtestAccuracyKey") != bot or snapshot["ruleTransitions"]:
            raise ValueError(f"Review rule identity for {key}")
        data = json.loads((directory / f"{key}.result").read_text(encoding="utf-8"))
        samples = {}
        for variant in ("base", "candidate"):
            full = data[variant]["full"]
            if max(full["years"]) != through[:4]:
                raise ValueError(f"Wrong period for {key}")
            samples[variant] = count(directory / f"{key}.{variant}.csv", full, through)
        sample = dict(**samples["base"], version=snapshot["version"], through=through,
                      proxy=key in PROXY, candidate=dict(**samples["candidate"],
                      label=LABELS[data["variant"]]))
        ledger[bot] = dict(percent=sample["percent"] or 0, sample=sample)
    return ledger


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("through")
    args = parser.parse_args()
    print(json.dumps(export(args.directory, args.through), indent=2, ensure_ascii=False))
