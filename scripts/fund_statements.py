"""Read consolidated A-share statements from locally observed source snapshots."""
import hashlib
import json
import math
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

from cn_daily_store.session_status import SOURCE as BAOSTOCK_SOURCE, read_archive

REPORT_TYPES={"03-31":"一季报","06-30":"中报","09-30":"三季报","12-31":"年报"}
QUARTER_TYPES={"03-31":"一季度","06-30":"二季度","09-30":"三季度","12-31":"四季度"}
EPS_KINDS=("eps_general","eps_bank","eps_insurance","eps_securities")
FINANCIAL_BALANCE_KINDS=("bank_balance","insurance_balance","securities_balance")
VALUATION_SOURCE="https://datacenter-web.eastmoney.com/api/data/v1/get"
STATEMENT_MAX_AGE = timedelta(days=7)


def five_year_start(day):
    try:
        return day.replace(year=day.year-5)
    except ValueError:
        return day.replace(year=day.year-5,day=28)


def recently_captured(root, period, kind, now, age, required_field=None):
    for captured, _, record in archived_versions(root, period, kind):
        if required_field and required_field not in record.get("fields", []):
            continue
        if now - age <= captured <= now:
            return True
    return False


def archived_versions(root, period, kind):
    relative = Path(period, kind, "manifest.json")
    for manifest in [root / relative, *(root / "snapshots").glob(f"*/{relative.as_posix()}")]:
        if manifest.is_file():
            receipt = json.loads(manifest.read_bytes())
            yield datetime.fromisoformat(receipt["capturedAt"]), manifest, receipt


def archive_records(directory, receipt):
    filenames = set()
    row_count = 0
    for page in receipt["pages"]:
        name = page["file"]
        if not name.startswith("page-") or "/" in name or "\\" in name or name in filenames:
            raise ValueError("财报数据分页清单包含重复记录或非法文件名")
        filenames.add(name)
        raw = (directory / name).read_bytes()
        if hashlib.sha256(raw).hexdigest() != page["sha256"]:
            raise ValueError(f"财报数据分页 SHA-256 校验失败：{directory / name}")
        rows = json.loads(raw)["result"]["data"]
        row_count += len(rows)
        yield from rows
    if row_count != receipt["rows"]:
        raise ValueError(f"财报采集缺页：{directory}")


def read_statement_table(root, period, kind, cutoff, *, publication_dates=None):
    """Return only rows whose source version and local capture precede the cutoff."""
    available = [version for version in archived_versions(root, period, kind)
                 if cutoff-STATEMENT_MAX_AGE <= version[0] <= cutoff]
    if not available:
        return {}, None
    snapshot = max(available, key=lambda version: (version[0], version[1]))
    return read_archived_statement(snapshot, period, kind, cutoff, publication_dates)


def statement_input_status(root, period, kind, cutoff, *, research_root=None):
    """Describe one input after applying the same archive cutoff as the scanner."""
    captured = sorted(version[0] for version in archived_versions(root, period, kind))
    rows, received = read_statement_table(root, period, kind, cutoff)
    next_version = next((stamp for stamp in captured if stamp > cutoff), None)
    previous_version = next((stamp for stamp in reversed(captured) if stamp <= cutoff), None)
    if received is not None:
        status = "available" if rows else "no_eligible_rows"
    elif previous_version is not None and previous_version < cutoff - STATEMENT_MAX_AGE:
        status = "expired"
    elif previous_version is not None:
        status = "no_eligible_rows"
    else:
        status = "captured_later" if next_version is not None else "missing"
    result = {
        "kind": kind, "period": period, "status": status, "rowsAtCutoff": len(rows),
        "lastCaptureByCutoff": previous_version.isoformat() if previous_version else None,
        "firstCaptureAfterCutoff": next_version.isoformat() if next_version else None,
    }
    if research_root is not None:
        eligible = (stamp for stamp, _, _ in archived_versions(research_root, period, kind) if stamp > cutoff)
        research_capture = min(eligible, default=None)
        if research_capture is not None:
            result["firstResearchCaptureAfterCutoff"] = research_capture.isoformat()
    return result


def read_archived_statement(snapshot, period, kind, cutoff, publication_dates=None):
    captured, manifest, receipt = snapshot
    period_end = date.fromisoformat(period)
    directory = manifest.parent
    if receipt["period"] != period or receipt["kind"] != kind:
        raise ValueError(f"财报采集清单与目录不符：{period} {kind}")
    if (kind == "dividend" and period_end >= captured.date()
            or kind == "valuation" and (period_end > captured.date()
                                         or period_end == captured.date() and captured.hour < 15)):
        return {}, None

    records, revisions, conflicts = {}, {}, set()
    day_field = "TRADE_DATE" if kind == "valuation" else "REPORT_DATE"
    captured_only = kind in ("dividend", "valuation")
    for row in archive_records(directory, receipt):
        code = row.get("SECUCODE")
        if not code or str(row.get(day_field))[:10] != period:
            continue
        if captured_only:
            notice = captured.isoformat()
        else:
            if kind in ("quality", "parent_balance", "financing", *EPS_KINDS, *FINANCIAL_BALANCE_KINDS):
                types = QUARTER_TYPES if kind in EPS_KINDS else REPORT_TYPES
                if row.get("REPORT_TYPE") != types[period[5:]] or row.get("CURRENCY") != "CNY":
                    continue
                revision = str(row.get("UPDATE_DATE") or "")[:10]
            elif row.get("REPORT_TYPE_CODE") == "001":
                revision = ""
            else:
                continue
            notice = str(row.get("NOTICE_DATE") or "")[:10]
            try:
                announced = date.fromisoformat(notice)
                updated = date.fromisoformat(revision) if revision else announced
            except ValueError:
                continue
            available_date = max(announced, updated)
            dates = publication_dates.get(code, ()) if publication_dates is not None else ()
            if not period_end < announced or available_date >= cutoff.date() and available_date.isoformat() not in dates:
                continue
            notice = max(announced,updated).isoformat()
        previous = records.get(code)
        if previous is None or notice > revisions[code]:
            records[code] = row
            revisions[code] = notice
            conflicts.discard(code)
        elif notice == revisions[code] and row != previous:
            conflicts.add(code)
    for code in conflicts:
        records.pop(code)
    return records, receipt["capturedAt"]


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def valuation_evidence(root, period, prices, cutoff):
    """Cross-check the vendor's dated valuation with the shared unadjusted close."""
    rows, known_at = read_statement_table(root, period, "valuation", cutoff)
    return match_valuation_closes(rows, known_at, period, prices)


def match_valuation_closes(rows, known_at, period, prices):
    verified = {}
    for code, close in prices.items():
        row = rows.get(code, {})
        published_close = row.get("CLOSE_PRICE")
        shares = row.get("TOTAL_SHARES")
        market_cap = row.get("TOTAL_MARKET_CAP")
        if not all(finite(value) and value > 0 for value in (published_close, shares, market_cap)):
            continue
        if not math.isclose(close, published_close, rel_tol=0, abs_tol=.005):
            continue
        if not math.isclose(close * shares, market_cap, rel_tol=1e-6, abs_tol=1):
            continue
        pe,pb = row.get("PE_TTM"),row.get("PB_MRQ")
        verified[code] = dict(marketCap=market_cap,totalShares=shares,tradeDate=period,knownAt=known_at,
                              peTtm=pe if finite(pe) else None,pb=pb if finite(pb) else None)
    return verified


def research_notice_manifest(root, category, period):
    directory = root / category
    dated_manifest = directory / period / "manifest.json"
    return dated_manifest if dated_manifest.is_file() else directory / (period + ".json")


def research_dated_valuation(root, period, prices, cutoff, observed_through, *, symbols=()):
    """Verify later dated valuations for research without making them strategy inputs."""
    versions = [version for version in archived_versions(root,period,"valuation")
                if version[2].get("source")==VALUATION_SOURCE
                and cutoff < version[0] <= min(observed_through,cutoff+timedelta(days=7))]
    if not versions:
        return {}
    snapshot = max(versions,key=lambda version:(version[0],version[1]))
    _, manifest, receipt = snapshot
    rows, known_at = read_archived_statement(snapshot,period,"valuation",cutoff)
    verified = match_valuation_closes(rows,known_at,period,prices)
    evidence = dict(tradeDate=period,observedAt=known_at,source=VALUATION_SOURCE,sourceRows=receipt["rows"],
                    matched=len(verified),expected=len(prices),
                    archiveSha256=hashlib.sha256(manifest.read_bytes()).hexdigest())
    if symbols:
        evidence["requested"] = [dict(code=code,unadjustedClose=prices[code],**verified[code])
                                 for code in sorted(symbols) if code in verified]
    reference = root / "bao-stock" / (period+".json.gz")
    if reference.is_file():
        archive = read_archive(reference,include_valuation=True)
        if archive.session != period:
            raise ValueError("估值核验的 BaoStock 日线与目标交易日不同")
        if datetime.fromisoformat(archive.observed_at) <= min(observed_through,cutoff+timedelta(days=7)):
            cross = compare_daily_valuation(verified,prices,archive)
            evidence["crossSource"] = cross
            discrepancies = set(cross["peTtm"]["disagreeingCodes"]) | set(cross["pb"]["disagreeingCodes"])
            capital = research_notice_manifest(root, "capital-changes", period)
            if discrepancies and capital.is_file():
                changes = explain_valuation_changes(capital,discrepancies,verified,archive,cutoff,observed_through)
                if changes:
                    evidence["capitalChanges"] = changes
            restated = research_notice_manifest(root, "financial-restatements", period)
            if discrepancies and restated.is_file():
                changes = explain_valuation_restatements(restated,discrepancies,verified,archive,cutoff,observed_through)
                if changes:
                    evidence["financialRestatements"] = changes
    return evidence


def compare_daily_valuation(values, prices, archive):
    columns = ("peTtm","pb")
    counts = {key:dict(compared=0,agreedAtRounding=0,disagreeingCodes=[]) for key in columns}
    matched = 0
    # The primary source publishes up to eight decimals, BaoStock six.
    precision = Decimal("0.000000505")
    for code, ratios in archive.valuation_ratios.items():
        if code not in values or not archive.rows[code].agrees_with_bar(prices[code],1):
            continue
        matched += 1
        for key, reference in zip(columns,ratios,strict=True):
            primary = values[code][key]
            if primary is None or reference is None:
                continue
            counts[key]["compared"] += 1
            if abs(Decimal(str(primary))-reference)<=precision:
                counts[key]["agreedAtRounding"] += 1
            else:
                counts[key]["disagreeingCodes"].append(code)
    for report in counts.values():
        report["disagreeingCodes"].sort()
    return dict(source=BAOSTOCK_SOURCE,observedAt=archive.observed_at,archiveSha256=archive.sha256,
                closeMatched=matched,**counts)


def explain_valuation_changes(manifest, discrepancies, values, archive, cutoff, observed_through):
    """Test the effect of issuer-confirmed share counts on reported ratio differences."""
    payload = manifest.read_bytes()
    receipt = json.loads(payload)
    observed = datetime.fromisoformat(receipt["observedAt"])
    if receipt["version"] != 1 or observed.utcoffset() is None:
        raise ValueError("历史股本核对归档版本或取得时间无效")
    if observed > observed_through:
        return {}
    records = {}
    for row in receipt["changes"]:
        code = row["code"]
        if code not in discrepancies:
            continue
        if code in records:
            raise ValueError(f"{code} 有多条相同日期的股本核对记录")
        before, after = row["referenceShares"], row["effectiveShares"]
        if type(before) is not int or type(after) is not int or min(before,after)<=0 or before==after:
            raise ValueError(f"{code} 公告股本无效")
        effective = date.fromisoformat(row["effectiveDate"])
        published = datetime.fromisoformat(row["publishedAt"])
        if effective > cutoff.date() or published.utcoffset() is None or published > observed:
            raise ValueError(f"{code} 公告股本日期或披露时间超出证据范围")
        for document in row["documents"]:
            name = document["file"]
            if Path(name).name!=name or not name.endswith(".pdf"):
                raise ValueError("股本公告文件名无效")
            with (manifest.parent/name).open("rb") as source:
                digest = hashlib.file_digest(source,"sha256").hexdigest()
            if digest != document["sha256"]:
                raise ValueError(f"{code} 股本公告摘要校验失败")
        if not row["documents"] or not row["publicationSource"]:
            raise ValueError(f"{code} 缺少股本公告或披露时间来源")
        current = values[code]
        scale = Decimal(before)/Decimal(after)
        # Rescaling also rescales the primary source's rounding error.
        rounding = Decimal("0.0000005")+abs(scale)*Decimal("0.000000005")
        checks = {}
        for key, reference in zip(("peTtm","pb"),archive.valuation_ratios[code],strict=True):
            primary = current[key]
            if primary is not None and reference is not None:
                checks[key] = abs(Decimal(str(primary))*scale-reference)<=rounding
        records[code] = {**row,"primarySharesMatch":current["totalShares"]==after,"ratioChecks":checks,
                         "releasedByCutoff":published<=cutoff,
                         "explained":current["totalShares"]==after and len(checks)==2 and all(checks.values())}
    return dict(observedAt=receipt["observedAt"],archiveSha256=hashlib.sha256(payload).hexdigest(),
                records=[records[code] for code in sorted(records)])


def explain_valuation_restatements(manifest, discrepancies, values, archive, cutoff, observed_through):
    """Recalculate both versions of PE and PB at the same verified market cap."""
    payload=manifest.read_bytes()
    receipt=json.loads(payload)
    observed=datetime.fromisoformat(receipt["observedAt"])
    if receipt["version"]!=1 or receipt["tradeDate"]!=cutoff.date().isoformat() or observed.utcoffset() is None:
        raise ValueError("财报重述归档版本、交易日或取得时间无效")
    if observed>observed_through:
        return {}
    records={}
    for row in receipt["changes"]:
        code=row["code"]
        if code not in discrepancies:
            continue
        if code in records:
            raise ValueError(f"{code} 有多条财报重述核对记录")
        published=datetime.fromisoformat(row["publishedAt"])
        if published.utcoffset() is None or published>observed or not row["documents"] or not row["publicationSource"]:
            raise ValueError(f"{code} 财报重述缺少原件或有效披露时间")
        for document in row["documents"]:
            name=document["file"]
            if Path(name).name!=name or not name.endswith(".pdf"):
                raise ValueError("财报重述文件名无效")
            with (manifest.parent/name).open("rb") as source:
                if hashlib.file_digest(source,"sha256").hexdigest()!=document["sha256"]:
                    raise ValueError(f"{code} 财报重述摘要校验失败")
        current=values[code]
        market=Decimal(str(current["marketCap"]))
        before=restated_ratios(row["before"],market)
        after=restated_ratios(row["after"],market)
        comparison={}
        for key,reference in zip(("peTtm","pb"),archive.valuation_ratios[code],strict=True):
            primary=current[key]
            comparison[key]={"before":str(before[key]),"after":str(after[key]),
                "baoStockUsesOriginal":reference is not None and abs(before[key]-reference)<=Decimal("0.0000005"),
                "eastmoneyUsesRestated":primary is not None and abs(after[key]-Decimal(str(primary)))<=Decimal("0.000000005")}
        records[code]={**row,"marketCap":str(market),"ratioChecks":comparison,"releasedByCutoff":published<=cutoff,
            "explained":all(axis["baoStockUsesOriginal"] and axis["eastmoneyUsesRestated"] for axis in comparison.values())}
    return dict(observedAt=receipt["observedAt"],archiveSha256=hashlib.sha256(payload).hexdigest(),
                records=[records[code] for code in sorted(records)])


def restated_ratios(report, market):
    try:
        annual,current,prior,equity=(Decimal(report[field]) for field in
            ("lastAnnualProfit","currentYtdProfit","priorYearYtdProfit","parentEquity"))
    except (InvalidOperation,TypeError,KeyError):
        raise ValueError("重述原始报告数值无效") from None
    if not all(amount.is_finite() for amount in (annual,current,prior,equity)) or equity<=0 or annual+current==prior:
        raise ValueError("重述原始报告数据无法复算估值")
    return dict(peTtm=market/(annual+current-prior),pb=market/equity)


def dividend_periods(day):
    return [f"{day.year - n}-12-31" for n in range(1, 4)]


def dividend_statement_evidence(root, codes, cutoff):
    periods = dividend_periods(cutoff.date())
    income, income_known_at = read_statement_table(root, periods[0], "income", cutoff)
    cashflow = [read_statement_table(root, period, "cashflow", cutoff) for period in periods]
    dividends = [read_statement_table(root, period, "dividend", cutoff) for period in periods]
    evidence = {}
    for code in codes:
        report = income.get(code, {})
        profit = report.get("PARENT_NETPROFIT")
        if not finite(profit):
            continue
        annual_cashflow = [rows.get(code, {}).get("NETCASH_OPERATE") for rows, _ in cashflow]
        detail = {"latestAnnualProfit": profit, "profitPeriod": periods[0], "profitKnownAt": income_known_at}
        if all(map(finite, annual_cashflow)):
            detail.update(threeYearOperatingCashFlow=sum(annual_cashflow), operatingCashFlowPeriods=periods,
                          operatingCashFlowKnownAt=max(captured for _, captured in cashflow),
                          scope="现金流与净利润已核验，尚待核验现金分红总额与覆盖倍数")
        distributions = [rows.get(code, {}) for rows, _ in dividends]
        implemented = [row.get("DIVIDEND_IMPLE") for row in distributions]
        # A still partially implemented annual plan would underestimate the cash obligation.
        complete = [finite(cash) and cash >= 0 and finite(row.get("DIVIDEND_PLAN"))
                    and math.isclose(cash, row["DIVIDEND_PLAN"], rel_tol=0, abs_tol=.01)
                    for cash, row in zip(implemented, distributions)]
        if all(complete[:2]) and implemented[1] > 0:
            detail["annualDividendCut"] = 1 - implemented[0] / implemented[1]
        if all(complete) and sum(implemented) > 0 and "threeYearOperatingCashFlow" in detail:
            cash_total = sum(implemented)
            detail.update(threeYearCashDividends=cash_total, dividendPeriods=periods,
                          dividendsKnownAt=max(captured for _, captured in dividends),
                          cashFlowCoverage=detail["threeYearOperatingCashFlow"]/cash_total,
                          scope="已实施现金分红总额与同期合并经营现金流")
        evidence[code] = detail
    return evidence
