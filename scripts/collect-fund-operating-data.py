"""Refresh verified closing valuations and operating statements for strategy scans."""
import argparse
import json
import sqlite3
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

from fund_cashflow import reporting_periods
from fund_fscore import fscore_periods
from fund_quality import financial_periods
from fund_statements import FINANCIAL_BALANCE_KINDS, recently_captured, valuation_evidence
from fund_value import value_periods


def closing_prices(db_path, day):
    with sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        rows = db.execute("""SELECT code,close FROM bars JOIN securities USING(code)
                             WHERE date=? AND close>0 AND volume>0
                               AND board IN ('sh_main','sz_main','star','chinext')""", (day,))
        return dict(rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--daily", type=Path, required=True)
    parser.add_argument("--trade-date", type=date.fromisoformat, required=True)
    parser.add_argument("--quality", action="store_true")
    parser.add_argument("--fscore", action="store_true")
    parser.add_argument("--value", action="store_true")
    parser.add_argument("--value-holding", action="append", default=[])
    args = parser.parse_args()
    now = datetime.now(timezone(timedelta(hours=8)))
    day = args.trade_date.isoformat()
    if args.trade_date != now.date() or now.hour < 15:
        parser.error("盘后刷新只接受本机当前交易日")

    output = args.output
    root = output / "statements"
    receipt = output / "operating-refresh.json"
    if receipt.is_file():
        previous = json.loads(receipt.read_bytes())
        if (previous["date"] == day and (not args.quality or previous.get("quality"))
                and (not args.fscore or previous.get("fscore")) and (not args.value
                or previous.get("value") and not previous.get("valueRemaining")
                and sorted(args.value_holding)==previous.get("valueHoldings"))):
            return
    prices = closing_prices(args.daily, day)
    if len(prices) < 3000:
        raise ValueError("本地收盘价尚未备齐")

    collector = Path(__file__).with_name("collect-fund-statements.py")
    targets, annual, cashflow = reporting_periods(args.trade_date)
    reports = {"cashflow": cashflow, "income": annual}
    if args.quality:
        _, quality_annual, indicators, balances = financial_periods(args.trade_date)
        reports.update(quality=indicators,parent_balance=balances,
                       cashflow=sorted(set(cashflow)|set(quality_annual)))
    if args.fscore:
        _, fscore_income, fscore_balances, financing = fscore_periods(args.trade_date)
        reports.update(income=sorted(set(annual)|set(fscore_income)), financing=financing,
                       parent_balance=sorted(set(reports.get("parent_balance",[]))|set(fscore_balances)))
        from fund_turnaround import periods as turnaround_periods
        for key, dates in turnaround_periods(args.trade_date.year-1).items():
            reports[key]=sorted(set(reports[key])|set(dates))
    if args.value:
        value_books,value_annual,value_income=value_periods(args.trade_date)
        reports.update(income=sorted(set(reports["income"])|set(value_income)),
                       cashflow=sorted(set(reports["cashflow"])|set(value_annual)),
                       parent_balance=sorted(set(reports.get("parent_balance",[]))|set(value_books)))
        reports.update({kind:value_books for kind in FINANCIAL_BALANCE_KINDS})
    current = set(targets[:2] if targets[0].endswith("03-31") else targets[:1])
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output, prefix=".operating-refresh-") as temporary:
        stage = Path(temporary) / "statements"
        verified = valuation_evidence(root,day,prices,now)
        if not verified:
            subprocess.run([sys.executable, str(collector), "--trade-date", day, "--output", str(stage)], check=True)
            verified = valuation_evidence(stage,day,prices,datetime.now(now.tzinfo))
        if len(verified) / len(prices) < .95:
            raise ValueError("市值与实际收盘价一致的股票不足 95%")

        refreshed = 0
        for kind, periods in reports.items():
            required_field = "TOTAL_NONCURRENT_LIAB" if args.fscore and kind=="parent_balance" else None
            needed = [period for period in periods if not recently_captured(root,period,kind,now,
                      now-midnight if period in current else timedelta(days=5),required_field)]
            if needed:
                arguments = [value for period in needed for value in ("--period", period)]
                subprocess.run([sys.executable, str(collector), "--kind", kind, "--skip-empty",
                                "--output", str(stage), *arguments], check=True)
                refreshed += sum((stage / period / kind / "manifest.json").is_file() for period in needed)
        recorded = datetime.now(now.tzinfo)
        if stage.is_dir():
            snapshots = root / "snapshots"
            snapshots.mkdir(parents=True, exist_ok=True)
            stage.rename(snapshots / recorded.strftime("%Y-%m-%d_%H%M%S_%f"))
        history_count = 0
        scanner = collector.with_name("fund-strategy-scan.py")
        catalog = collector.resolve().parent.parent / "config" / "fund-strategies.json"
        command = [sys.executable,str(scanner),str(args.daily),day,str(catalog),str(output)]
        if args.quality:
            candidates=json.loads(subprocess.check_output([*command,"--quality-candidates"]))
            has_history = any((root/"pe-history").glob("*/*/manifest.json"))
            if candidates["symbols"] and (candidates["monthEnd"] or not has_history):
                list_file = Path(temporary) / "symbols.txt"
                list_file.write_text("\n".join(candidates["symbols"]), encoding="utf-8")
                subprocess.run([sys.executable, str(collector), "--pe-date", day,
                                "--symbols-file", str(list_file), "--output", str(root)], check=True)
                history_count = len(candidates["symbols"])
        value_count=value_remaining=0
        if args.value:
            held=[part for code in sorted(args.value_holding) for part in ("--value-holding",code)]
            candidates=json.loads(subprocess.check_output([*command,"--value-candidates",*held]))
            cutoff_day=(args.trade_date-timedelta(days=5)).isoformat()
            with sqlite3.connect(args.daily.resolve().as_uri()+"?mode=ro",uri=True) as db:
                market_days=[value for value, in db.execute("SELECT date FROM calendar WHERE date BETWEEN ? AND ?",
                                                           (cutoff_day,day))]
            quote_gaps=[date for date in market_days if date!=day and not recently_captured(root,date,"valuation",now,timedelta(days=7))]
            usable_from=max(quote_gaps,default=cutoff_day)
            archives=root/"dual-history"
            cached={symbol.name for directory in archives.glob("*") if usable_from<=directory.name<=day
                    for symbol in directory.iterdir() if (symbol/"manifest.json").is_file()}
            missing=[code for code in candidates["symbols"] if code not in cached]
            batch=missing[:60]
            if batch:
                list_file=Path(temporary)/"value-symbols.txt"
                list_file.write_text("\n".join(batch), encoding="utf-8")
                subprocess.run([sys.executable,str(collector),"--pe-date",day,"--with-pb",
                                "--symbols-file",str(list_file),"--output",str(root)],check=True)
            value_count=len(batch)
            value_remaining=len(missing)-value_count
        marker = Path(temporary) / "receipt.json"
        result = {"date": day, "completedAt": datetime.now(now.tzinfo).isoformat(), "verifiedValuations": len(verified),
                  "localCloses": len(prices), "statementTablesRefreshed": refreshed,
                  "quality": args.quality, "qualityValuationHistories": history_count, "fscore": args.fscore,
                  "value":args.value,"valueValuationHistories":value_count,"valueRemaining":value_remaining,
                  "valueHoldings":sorted(args.value_holding)}
        marker.write_text(json.dumps(result), encoding="utf-8")
        marker.replace(receipt)
        print(json.dumps(result))


if __name__ == "__main__":
    main()
