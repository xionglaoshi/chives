"""Refresh the shared archives required by the long-run dividend strategy."""
import argparse
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output = args.output
    started = datetime.now(timezone(timedelta(hours=8)))
    marker = output / "dividend-refresh.json"
    if marker.is_file():
        saved = json.loads(marker.read_bytes())
        completed = datetime.fromisoformat(saved["completedAt"])
        name = saved["snapshot"]
        if (started - timedelta(days=5) <= completed <= started
                and name == Path(name).name
                and (output / "distributions" / name / "收集回执.json").is_file()
                and (output / "statements" / "snapshots" / name).is_dir()):
            return

    scripts = Path(__file__).resolve().parent
    year = started.year
    stamp = started.strftime("%Y-%m-%d_%H%M%S_%f")
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output, prefix=".dividend-refresh-") as directory:
        stage = Path(directory)
        periods = [argument for previous in range(year - 1, year - 4, -1)
                   for argument in ("--period", f"{previous}-12-31")]
        subprocess.run([sys.executable, str(scripts / "collect-fund-statements.py"), *periods,
                        "--kind", "cashflow", "--kind", "income", "--kind", "dividend",
                        "--output", str(stage / "statements")], check=True)
        subprocess.run([sys.executable, str(scripts / "collect-fund-distributions.py"),
                        "--from-date", f"{year - 6}-01-01", "--through", started.date().isoformat(),
                        "--output", str(stage / "distributions")], check=True)
        archive = output / "statements" / "snapshots"
        archive.mkdir(parents=True, exist_ok=True)
        distributions = output / "distributions"
        distributions.mkdir(exist_ok=True)
        (stage / "statements").rename(archive / stamp)
        (stage / "distributions").rename(distributions / stamp)
        completed = datetime.now(started.tzinfo).isoformat()
        next_marker = stage / "receipt.json"
        next_marker.write_text(json.dumps({"completedAt": completed, "snapshot": stamp}), encoding="utf-8")
        next_marker.replace(marker)


if __name__ == "__main__":
    main()
