"""Pin round inputs before forward observations arrive."""
import argparse
from datetime import date
from hashlib import sha256
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PINNED_FILES = ("result", "snapshot", "reply", "candidate.csv", "base.csv")


def inputs(research, cutoff):
    funds = {}
    for spec in json.loads((ROOT / "config/fund-strategies.json").read_text(encoding="utf-8")):
        key = spec["id"]
        pin = {suffix: sha256((research / f"{key}.{suffix}").read_bytes()).hexdigest()
               for suffix in PINNED_FILES}
        snapshot = json.loads((research / f"{key}.snapshot").read_text(encoding="utf-8"))
        pin["version"] = snapshot["version"]
        if snapshot.get("backtestAccuracyKey") != spec["botId"]:
            raise ValueError(f"无法确认 {key} 的策略身份")
        funds[key] = pin
    return {"trainingThrough": str(cutoff), "funds": funds}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("research", type=Path)
    parser.add_argument("cutoff", type=date.fromisoformat)
    parser.add_argument("lock", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    actual = inputs(args.research, args.cutoff)
    if args.verify:
        if actual != json.loads(args.lock.read_text(encoding="utf-8")):
            raise SystemExit("候选文件或训练截止日已变化")
    else:
        with args.lock.open("x", encoding="utf-8") as output:
            json.dump(actual, output, indent=2)
