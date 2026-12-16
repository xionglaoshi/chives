"""Point-in-time single-quarter EPS surprise and public filing evidence."""
import hashlib
import json
import re
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from statistics import pstdev

from fund_conditions import fact, measure
from fund_statements import EPS_KINDS, finite, read_statement_table

CHINA = timezone(timedelta(hours=8))
FILING_SOURCE = "https://np-anotice-stock.eastmoney.com/api/security/ann"
ENDINGS = (("12-31", "年?度"), ("09-30", "第?三季(?:度)?"), ("06-30", "半年度"), ("03-31", "第?一季(?:度)?"))
REPORT_PERIOD = r"(\d{4})年("+"|".join(pattern for _, pattern in ENDINGS)+r")"
FULL_FILING = re.compile(REPORT_PERIOD+r"报告(?:（([^）]+)）)?$")
PERIOD_LABEL = re.compile(REPORT_PERIOD)
RESTATED_STATEMENTS = re.compile(r"(?:更正|修订|重述)后的(?P<periods>.+?)财务报表(?:及(?:相关)?附注)?$")
CORRECTION = re.compile(r"更正|修订|更新")


def quarter_ends(day, count=15):
    return [end for year in range(day.year, day.year - 5, -1) for ending, _ in ENDINGS
            if (end := f"{year}-{ending}") < day.isoformat()][:count]


def publication_time(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d:\d{3}", value):
        return None
    try:
        stamp = datetime.fromisoformat(value[:19] + "." + value[20:]).replace(tzinfo=CHINA)
    except ValueError:
        return None
    if stamp.hour or stamp.minute or stamp.second or stamp.microsecond:
        return stamp


def filing_identity(row):
    title = row.get("title_ch") or row.get("title") or ""
    if not re.fullmatch(r"AN\d{18}", row.get("art_code", "")):
        return None
    normal_title = title.replace("(", "（").replace(")", "）")
    match = FULL_FILING.search(normal_title)
    if match:
        year, label, amendment = match.groups()
        revised = bool(amendment and CORRECTION.search(amendment))
        if amendment and not revised and amendment != "全文":
            return None
        labels = [(year, label)]
    elif statements := RESTATED_STATEMENTS.search(normal_title):
        pieces = re.split(r"[、，,]", statements["periods"])
        matches = [PERIOD_LABEL.fullmatch(piece.strip()) for piece in pieces]
        if not all(matches):
            return None
        labels = [period.groups() for period in matches]
        revised = True
    else:
        return None
    periods = tuple(dict.fromkeys(
        year+"-"+next(ending for ending,pattern in ENDINGS if re.fullmatch(pattern,label))
        for year,label in labels
    ))
    codes = set()
    for item in row.get("codes", []):
        symbol = item.get("stock_code", "")
        if not re.fullmatch(r"\d{6}", symbol) or "A" not in item.get("ann_type", "").split(","):
            continue
        exchange = {"0": "SZ", "1": "SH"}.get(item.get("market_code"))
        if exchange and "BJA" not in item.get("ann_type", "").split(","):
            codes.add(f"{symbol}.{exchange}")
    if len(codes) != 1:
        return None
    return codes.pop(), periods, title, revised


def parse_filing(row, captured):
    identity = filing_identity(row)
    if identity is None:
        return ()
    code, periods, title, revised = identity
    publication = publication_time(row.get("display_time"))
    vendor_recorded = publication_time(row.get("eiTime"))
    try:
        filing_day = date.fromisoformat(row["notice_date"][:10])
    except (KeyError, TypeError, ValueError):
        return ()
    if (publication is None or publication > captured
            or any(date.fromisoformat(period) >= publication.date() for period in periods)):
        return ()
    if vendor_recorded is None or vendor_recorded < publication or vendor_recorded > captured:
        return ()
    if not timedelta(0) <= filing_day - publication.date() <= timedelta(days=4):
        return ()
    evidence = {
        "announcementId": row["art_code"],
        "announcementTitle": title,
        "publishedAt": publication.isoformat(timespec="milliseconds"),
        "firstKnownAt": vendor_recorded.isoformat(timespec="milliseconds"),
        "filingDay": filing_day.isoformat(),
        "revision": revised,
    }
    return tuple((code,period,evidence) for period in periods)


def filing_archive_rows(path, receipt):
    seen = set()
    for page in receipt["pages"]:
        name = page["file"]
        if not re.fullmatch(r"page-\d{3}.json", name):
            raise ValueError("公告分页文件名无效")
        payload = (path.parent / name).read_bytes()
        if hashlib.sha256(payload).hexdigest() != page["sha256"]:
            raise ValueError("公告分页校验失败")
        response = json.loads(payload)["data"]
        if response["total_hits"] != receipt["rows"]:
            raise ValueError("公告源在分页之间变化")
        for row in response["list"]:
            identity = row["art_code"]
            if identity in seen:
                raise ValueError("公告源分页出现重复记录")
            seen.add(identity)
            yield row
    if len(seen) != receipt["rows"]:
        raise ValueError("公告源未采全")


def read_filing_coverage(root, cohort_start, cutoff, filing_end):
    """Use only complete captures made at or before the decision as-of time."""
    by_day = defaultdict(list)
    if not root.is_dir():
        return {}, False
    for path in root.glob("*/manifest.json"):
        receipt = json.loads(path.read_bytes())
        captured = datetime.fromisoformat(receipt["capturedAt"])
        if captured > cutoff or receipt["begin"] > filing_end:
            continue
        if receipt["end"] < (cohort_start.date()-timedelta(days=145)).isoformat():
            continue
        by_day[(receipt["begin"], receipt["end"])].append((captured, path, receipt))
    filings = {}
    coverage, doubtful_cohort = False, False
    for versions in by_day.values():
        captured, path, receipt = max(versions)
        if (receipt.get("version") == 1 and receipt["begin"] <= cohort_start.date().isoformat()
                and receipt["end"] >= filing_end and cutoff-captured <= timedelta(minutes=60)):
            coverage = True
        for row in filing_archive_rows(path, receipt):
            parsed = parse_filing(row, captured)
            for code,period,filing in parsed:
                if datetime.fromisoformat(filing["firstKnownAt"]) <= cutoff:
                    filings[(code, period, filing["announcementId"])] = filing
            if not parsed and (identity:=filing_identity(row)) is not None and not identity[3]:
                reported_day = str(row.get("notice_date") or "")[:10]
                if not reported_day or cohort_start.date().isoformat() <= reported_day <= filing_end:
                    doubtful_cohort = True
    return filings, coverage and not doubtful_cohort


def research_filing_summary(root, cohort_start, cutoff, observed_through):
    """Read later archives for disclosure evidence without giving them to the signal engine."""
    snapshots = []
    for path in root.glob("*/manifest.json"):
        raw = path.read_bytes()
        receipt = json.loads(raw)
        captured = datetime.fromisoformat(receipt["capturedAt"])
        if (receipt.get("version")==1 and receipt.get("source")==FILING_SOURCE and receipt.get("feed")=="all"
                and receipt["begin"]<=cohort_start.date().isoformat()
                and receipt["end"]>cutoff.date().isoformat()
                and cutoff<captured<=min(observed_through,cutoff+timedelta(days=7))):
            snapshots.append((captured,path,receipt,hashlib.sha256(raw).hexdigest()))
    if not snapshots:
        return {}
    captured,path,receipt,digest = max(snapshots,key=lambda item:(item[0],item[1]))
    first_filings, corrections, unresolved = set(), {}, []
    for row in filing_archive_rows(path,receipt):
        original = publication_time(row.get("display_time"))
        parsed = parse_filing(row,captured)
        for code,period,filing in parsed:
            if cohort_start<datetime.fromisoformat(filing["firstKnownAt"])<=cutoff:
                if filing["revision"]:
                    corrections.setdefault(filing["announcementId"],{"code":code,"periods":[],**filing})["periods"].append(period)
                else:
                    first_filings.add(filing["announcementId"])
        if original is not None and not cohort_start<original<=cutoff:
            continue
        title = row.get("title_ch") or row.get("title") or ""
        if parsed:
            if datetime.fromisoformat(parsed[0][2]["firstKnownAt"])>cutoff:
                unresolved.append({"id":row["art_code"],"title":title,"reason":"数据商入库晚于截止"})
        elif filing_identity(row) or re.search(r"会计差错更正|(?:更正|修订|重述)后.{0,60}财务报表",title):
            unresolved.append({"id":row["art_code"],"title":title})
    return {"observedAt":captured.isoformat(),"source":FILING_SOURCE,"archiveSha256":digest,
            "rows":receipt["rows"],"firstFilingIds":sorted(first_filings),
            "restatements":list(corrections.values()),"unresolved":unresolved}


def standardized_surprise(values):
    if len(values) != 13 or not all(map(finite, values)):
        return None
    previous = [values[i] - values[i+4] for i in range(1, 9)]
    volatility = pstdev(previous)
    if volatility > 0:
        return (values[0] - values[4]) / volatility


def verified_correction(certificates, source, score):
    if score is None or score >= 0:
        return None
    initial = source["NOTICE_DATE"][:10]
    updated = (source.get("UPDATE_DATE") or initial)[:10]
    if updated <= initial:
        return None
    originals = [reported for reported in certificates if not reported["revision"] and reported["filingDay"] == initial]
    if not originals:
        return None
    first = min(reported["publishedAt"] for reported in originals)
    candidates = [reported for reported in certificates if reported["revision"]
                  and reported["filingDay"] == updated and reported["publishedAt"] > first]
    if candidates:
        correction = max(candidates,key=lambda issued:issued["publishedAt"])
        return dict(id=correction["announcementId"],publishedAt=correction["publishedAt"],sue=score)


def earnings_evidence(statements, filing_root, listing, cutoff, cohort_start, filing_end):
    periods = quarter_ends(cutoff.date())
    filings, complete = read_filing_coverage(filing_root, cohort_start, cutoff, filing_end)
    by_report = defaultdict(list)
    for (code, period, _), filing in filings.items():
        by_report[(code, period)].append(filing)
    tables = {}
    for period in periods:
        public_dates = {code: {filing["filingDay"] for filing in reports}
                        for (code, issued_period), reports in by_report.items() if issued_period == period}
        period_rows = defaultdict(list)
        for kind in EPS_KINDS:
            rows, observed = read_statement_table(statements, period, kind, cutoff, publication_dates=public_dates)
            for code, row in rows.items():
                eps = row.get("BASIC_EPS")
                if code in listing and finite(eps):
                    period_rows[code].append((eps, observed, row))
        tables[period] = {code: entries[0] for code, entries in period_rows.items() if len(entries) == 1}

    verified, details, cohort = set(), {}, []
    for code, listed_at in listing.items():
        first = next((i for i, period in enumerate(periods[:3]) if code in tables[period]), None)
        if first is None:
            if listed_at and listed_at > periods[0]:
                verified.add(code)
            continue
        period = periods[first]
        window = periods[first:first+13]
        if listed_at and listed_at > window[-1]:
            verified.add(code)
            continue
        rows = [tables[quarter].get(code) for quarter in window]
        if len(rows) != 13 or any(row is None for row in rows):
            continue
        verified.add(code)
        score = standardized_surprise([row[0] for row in rows])
        eps, _, source = rows[0]
        initial = source["NOTICE_DATE"][:10]
        updated = (source.get("UPDATE_DATE") or initial)[:10]
        certificates = sorted(by_report[(code, period)], key=lambda report: report["publishedAt"])
        matching = [report for report in certificates if report["filingDay"] == initial and not report["revision"]]
        original = matching[0] if matching else None
        evidence = dict(sue=score,quarterEps=eps,lastYearQuarterEps=rows[4][0],reportPeriod=period,
                        filingDay=initial,knownAt=max(row[1] for row in rows))
        if original:
            evidence.update({key: value for key, value in original.items() if key not in ("revision", "filingDay")})
        evidence["newFiling"] = bool(original and datetime.fromisoformat(original["firstKnownAt"]) > cohort_start and updated <= initial)
        if evidence["newFiling"]:
            cohort.append((code, period, score))
        correction_evidence = {}
        for index, corrected in enumerate(periods[:3]):
            reports = by_report[(code, corrected)]
            if not any(report["revision"] for report in reports):
                continue
            corrected_rows = [tables[quarter].get(code) for quarter in periods[index:index+13]]
            if len(corrected_rows) != 13 or any(row is None for row in corrected_rows):
                continue
            revised_score = standardized_surprise([row[0] for row in corrected_rows])
            change = verified_correction(reports,corrected_rows[0][2],revised_score)
            if change:
                correction_evidence[corrected] = change
        if correction_evidence:
            evidence["earningsCorrections"] = correction_evidence
        if period in correction_evidence:
            correction = correction_evidence[period]
            evidence.update(correctionPeriod=period,correctionId=correction["id"],correctionPublishedAt=correction["publishedAt"])
        details[code] = evidence

    # Rank the whole disclosure cohort, including names that later fail the buy rules.
    recent_reports = {(code, period) for (code, period, _), filing in filings.items() if code in listing and not filing["revision"]
                      and datetime.fromisoformat(filing["firstKnownAt"]) > cohort_start
                      and (not listing[code] or listing[code] <= quarter_ends(date.fromisoformat(period)+timedelta(days=1),13)[-1])}
    if complete:
        for period in {reported for _, reported in recent_reports}:
            cohort_rows = [(code,score) for code, reported, score in cohort if reported == period]
            expected = {code for code, reported in recent_reports if reported == period}
            if {code for code,_ in cohort_rows} != expected:
                continue
            comparable = sorted((score for _, score in cohort_rows if score is not None), reverse=True)
            rank = {score: (i+1)/len(comparable) for i, score in enumerate(comparable)}
            for code, score in cohort_rows:
                if score is not None:
                    details[code].update(announcementRank=rank[score],announcementSample=len(comparable))
    return details, verified, complete


def earnings_flags(row, trace=None, *, minimum_sue=2, maximum_announcement_rank=.1):
    score = row["sue"]
    watch=measure(trace,"观察","标准化盈利变化 SUE",score,"gte",1)
    fresh=row.get("newFiling",True)
    if "newFiling" in row:
        fact(trace,"买入","本次窗口出现可核验的原始财报",fresh)
    buy=all((
        watch,
        measure(trace,"买入","本期单季度基本每股收益（元）",row.get("quarterEps"),"gt",0),
        measure(trace,"买入","标准化盈利变化 SUE",score,"gte",minimum_sue),
        measure(trace,"买入","已核验新公告的当批排名分位",row.get("announcementRank"),"lte",
                maximum_announcement_rank,applicable=fresh),
    ))
    sell=fact(trace,"退出","有财报更正，持仓须核对原入场报告期",bool(row.get("earningsCorrections") or row.get("correctionPeriod")))
    return watch,buy,sell
