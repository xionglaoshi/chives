"""Refresh both source datasets used to calculate earnings surprises."""
import argparse
import subprocess
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

from fund_earnings import CHINA, quarter_ends
from fund_statements import EPS_KINDS, recently_captured


def refresh(output, begin, end):
    now = datetime.now(CHINA)
    output.mkdir(parents=True, exist_ok=True)
    scripts = Path(__file__).resolve().parent
    subprocess.run([sys.executable,str(scripts/"collect-fund-filings.py"),"--output",str(output/"filings"),
                    "--begin",begin.isoformat(),"--end",end.isoformat()],check=True)
    root = output / "statements"
    periods = quarter_ends(now.date())
    midnight = now.replace(hour=0,minute=0,second=0,microsecond=0)
    with TemporaryDirectory(dir=output,prefix=".quarterly-eps-") as directory:
        stage = Path(directory) / "statements"
        for kind in EPS_KINDS:
            needed = [period for period in periods if not recently_captured(root,period,kind,now,
                      min(now-midnight,timedelta(minutes=30)) if period in periods[:2] else timedelta(days=5))]
            if needed:
                switches = [value for period in needed for value in ("--period", period)]
                subprocess.run([sys.executable,str(scripts/"collect-fund-statements.py"),"--output",str(stage),
                                "--skip-empty","--kind",kind,*switches],check=True)
        if stage.is_dir():
            snapshots = root / "snapshots"
            snapshots.mkdir(parents=True,exist_ok=True)
            stage.rename(snapshots/datetime.now(CHINA).strftime("%Y-%m-%d_%H%M%S_%f_earnings"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--begin",type=date.fromisoformat,required=True)
    parser.add_argument("--end",type=date.fromisoformat,required=True)
    args = parser.parse_args()
    refresh(args.output,args.begin,args.end)
