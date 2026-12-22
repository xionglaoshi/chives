"""Run the archived-evidence shadow comparison for all official funds."""
import argparse
from datetime import date
import json
import pickle
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def capture(command, destination):
    temporary = destination.with_suffix(".tmp")
    try:
        with temporary.open("w", encoding="utf-8") as output:
            subprocess.run(command, cwd=ROOT, stdout=output, check=True)
        json.loads(temporary.read_text(encoding="utf-8"))
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for field in ("research", "data", "daily"):
        p.add_argument(field, type=lambda path: Path(path).resolve())
    p.add_argument("history", help="可信本机矩阵路径，或 auto 从本机只读日线生成")
    for field in ("bots", "output"):
        p.add_argument(field, type=lambda path: Path(path).resolve())
    p.add_argument("cutoff", type=date.fromisoformat)
    p.add_argument("through", type=date.fromisoformat)
    args = p.parse_args()
    lock = args.research / "forward-lock.json"
    locked = lock.exists() and json.loads(lock.read_text(encoding="utf-8"))["trainingThrough"] == str(args.cutoff)
    def verify_inputs():
        subprocess.run([sys.executable, "scripts/fund-shadow-lock.py", args.research,
                        str(args.cutoff), lock, "--verify"], cwd=ROOT, check=True)
    if locked:
        verify_inputs()
    # A unique directory keeps previous audit receipts available.
    args.output.mkdir(mode=0o700)
    evidence, signals, opening = (args.output / f"{step}.json"
                                  for step in ("evidence", "signals", "opening"))
    if locked:
        (args.output / "forward-lock.json").write_bytes(lock.read_bytes())
    earnings = args.bots / "earnings_fund/fund/account.json"
    capture(["node", "scripts/fund-shadow-evidence.mjs", args.research, args.data,
             args.daily, str(args.cutoff), str(args.through), earnings], evidence)
    history = Path(args.history).resolve()
    if args.history == "auto":
        from fund_history import prepare

        history = args.output / "history.pickle"
        matrix = prepare(args.daily, str(args.through), all_rules=False)
        with history.open("xb") as output:
            pickle.dump(matrix, output, protocol=5)
        del matrix
    capture([sys.executable, "scripts/fund-shadow-signals.py", evidence, history], signals)
    capture(["node", "scripts/fund-shadow-opening.mjs", signals, args.data,
             str(args.through)], opening)
    catalog = json.loads((ROOT / "config/fund-strategies.json").read_text(encoding="utf-8"))
    results = {}
    for spec in catalog:
        key = spec["id"]
        proc = subprocess.run(
            ["node", "scripts/fund-shadow.mjs", key, args.bots / spec["botId"] / "fund",
             args.data, args.daily, str(args.through), str(args.cutoff), signals,
             args.output / "portfolio"],
            cwd=ROOT, capture_output=True, text=True, timeout=300, check=False,
        )
        if proc.returncode == 0:
            results[key] = json.loads(proc.stdout)
        else:
            results[key] = {"exitCode": proc.returncode, "error": proc.stderr}
    if locked:
        verify_inputs()
    (args.output / "summary.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
