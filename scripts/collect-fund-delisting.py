"""Archive confirmed A-share delisting intervals from issuer filings on CNINFO."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile

from chives_data.announcement import PdfExtractionError, extract_pdf_text, pdftotext_path, resolve_pdf_url
from chives_data.news_sources import ANNOUNCEMENT_PAGE_SIZE, CNINFO_STATIC, NewsSources
from chives_data.transport import HostGovernor, UpstreamError
from cn_daily_store.db import SHANGHAI, connect, init_schema
from cn_daily_store.delisting import MAX_NOTICE_SIZE, Notice, store_notices
from cn_daily_store.sources import board_for_digits

KEYWORDS = ("终止上市", "进入退市整理期")
DATE = r"([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日"
DECISION = (rf"终止上市决定(?:日期|日)[:：为]?{DATE}",
            rf"[于在]{DATE}(?:收到|作出).{{0,75}}?终止上市的决定",
            rf"[于在]{DATE}作出.{{0,30}}?终止上市(?:决定|的决定)")
START = (rf"{DATE}(?:起|复牌(?:并)?)?进入退市整理期",
         rf"进入退市整理期的起始日(?:为|[:：])?{DATE}")
REMOVE = (rf"(?:摘牌日期|终止上市暨摘牌日)(?:为|[:：])?{DATE}",
          rf"{DATE}(?:被摘牌|终止上市暨摘牌)")
NO_PHASE = r"不进入退市整理期|终止上市不适用退市整理期|同意公司股票主动终止上市"
TITLE = re.compile(r"终止上市(?:暨|及|并)摘牌|进入退市整理期(?:交易)?的公告|收到.*股票终止上市决定")


def date_mentions(text: str, patterns: tuple[str, ...]) -> set[date]:
    return {date(*(int(part) for part in hit.groups()))
            for pattern in patterns for hit in re.finditer(pattern, text)}


def parse_notice(code: str, url: str, published: date, observed: datetime, pdf: bytes, text: str) -> Notice:
    compact = re.sub(r"\s+", "", text)
    digits = code.split(".")[0]
    if not re.search(rf"证券代码[:：]{digits}(?![0-9])", compact):
        raise ValueError("公告原文未确认证券代码")
    decisions = date_mentions(compact, DECISION)
    starts = date_mentions(compact, START)
    # Read confirmed dates from their local context. A projected removal date
    # cannot close the interval even if a later section repeats it.
    confirmed = re.sub(r"(?:预计|暂定|如无特殊情况)[^。；]{0,64}", "", compact)
    removals = date_mentions(confirmed, REMOVE)
    no_phase = bool(re.search(NO_PHASE, compact))
    if len(decisions) != 1 or len(starts) > 1 or len(removals) > 1 or bool(starts) == no_phase:
        raise ValueError("退市决定、整理期或摘牌条件未在原文唯一确定")
    decision = decisions.pop()
    start = starts.pop() if starts else None
    removed = removals.pop() if removals else None
    if (decision > published or published > observed.date() or start and start < decision
        or removed and removed <= (start or decision)):
        raise ValueError("公告的生效时点顺序不成立")
    return Notice(code, decision.isoformat(), published.isoformat(), observed.isoformat(timespec="microseconds"),
                  start.isoformat() if start else None, removed.isoformat() if removed else None,
                  url, hashlib.sha256(pdf).hexdigest(), pdf)


def query_filings(source: NewsSources, start: date, end: date, pages: list) -> dict[str, tuple[str, date]]:
    filings: dict[str, tuple[str, date]] = {}
    for keyword in KEYWORDS:
        total = None
        seen = set()
        for number in range(1, 101):
            raw = source.announcement_page(number, start=start, end=end, keyword=keyword)
            body = json.loads(raw)
            pages.append({"keyword": keyword, "page": number, "raw": raw})
            items = body.get("announcements")
            declared = body.get("totalAnnouncement")
            has_more = body.get("hasMore")
            if (type(declared) is not int or declared < 0 or type(has_more) is not bool
                or (total is not None and declared != total) or (items is None and declared != 0)
                or (items is not None and not isinstance(items, list))):
                raise ValueError("公告检索的分页字段不完整或期间总数变化")
            total = declared
            for row in items or []:
                identifier = row.get("announcementId")
                if not isinstance(identifier, str) or not identifier.isdecimal() or identifier in seen:
                    raise ValueError("公告列表标识缺失或分页重复")
                seen.add(identifier)
                digits = row.get("secCode", "")
                board = board_for_digits(digits) if re.fullmatch(r"[0-9]{6}", digits) else None
                if not board or not TITLE.search(row.get("announcementTitle", "")):
                    continue
                venue = "SH" if board in ("sh_main", "star") else "SZ"
                path = row.get("adjunctUrl", "")
                url = resolve_pdf_url(f"https://{CNINFO_STATIC}/{path}")
                published = date.fromisoformat(url.rsplit("/", 2)[-2])
                if not start <= published <= end or not url.endswith(f"/{identifier}.PDF"):
                    raise ValueError("公告原件、标识与申报日期不一致")
                filings[url] = (f"{digits}.{venue}", published)
            if not has_more:
                if len(seen) != total:
                    raise ValueError("公告检索返回数量与上游总数不符")
                break
            if len(items or []) != ANNOUNCEMENT_PAGE_SIZE or len(seen) >= total:
                raise ValueError("公告检索页缺行")
        else:
            raise ValueError("公告检索超过分页上限，请缩短日期范围")
    return filings


def archive_bytes(target: Path, body: bytes) -> None:
    with NamedTemporaryFile(dir=target.parent, delete=False) as handle:
        handle.write(body)
        temporary = Path(handle.name)
    temporary.replace(target)


def collect(db: Path, start: date, end: date, *, if_due: bool) -> dict:
    archive = db.parent / "delisting-notices"
    archive.mkdir(parents=True, exist_ok=True)
    now = datetime.now(SHANGHAI)
    today = now.date()
    after_close = now.hour >= 15
    checkpoint = archive / "last-daily-refresh.json"
    if if_due and checkpoint.is_file():
        previous = json.loads(checkpoint.read_bytes())
        if (previous.get("runDate") == today.isoformat() and previous.get("through") == end.isoformat()
            and previous.get("afterClose") == after_close and previous.get("from") == start.isoformat()):
            return previous | {"skipped": True}
    source = NewsSources(HostGovernor())
    pages: list[dict] = []
    candidates = query_filings(source, start, end, pages)
    acquired = datetime.now(SHANGHAI)
    search_archive = json.dumps({"start": start.isoformat(), "end": end.isoformat(),
                                "observedAt": acquired.isoformat(), "pages": pages}, ensure_ascii=False).encode()
    search_digest = hashlib.sha256(search_archive).hexdigest()
    archive_bytes(archive / f"index-{search_digest}.json.gz", gzip.compress(search_archive, mtime=0))
    pending = []
    notices = []
    executable = pdftotext_path()
    with closing(connect(db)) as conn:
        init_schema(conn)
        known = dict(conn.execute("SELECT url,sha256 FROM delisting_notice ORDER BY observed_at"))
        by_digest = {row[0]: tuple(row[1:]) for row in conn.execute(
            "SELECT sha256,code,decision_on,starts_on,removed_on FROM delisting_notice"
        )}
        for url, (code, published) in sorted(candidates.items()):
            if url in known:
                path = archive / known[url]
                if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == known[url]:
                    continue
            digest = None
            try:
                pdf = source.download_pdf(url)
                observed = datetime.now(SHANGHAI)
                if len(pdf) > MAX_NOTICE_SIZE:
                    raise ValueError("公告原件超出归档大小")
                digest = hashlib.sha256(pdf).hexdigest()
                archive_bytes(archive / digest, pdf)
                if not executable:
                    raise ValueError("本机未配置公告文字提取工具")
                result = extract_pdf_text(pdf, executable=executable, max_chars=40_000)
                if result.truncated:
                    raise ValueError("公告文本超过可完整核验的长度")
                notice = parse_notice(code, url, published, observed, pdf, result.text)
                terms = (notice.code, notice.decision_on, notice.starts_on, notice.removed_on)
                if digest in by_digest:
                    if by_digest[digest] != terms:
                        raise ValueError("同一公告原件的新旧条款冲突")
                    continue
                by_digest[digest] = terms
                notices.append(notice)
            except (PdfExtractionError, UpstreamError, ValueError) as exc:
                pending.append({"code": code, "publishedOn": published.isoformat(), "url": url,
                                "sha256": digest, "reason": str(exc)})
        added = store_notices(conn, archive, notices)
    report = {"runDate": today.isoformat(), "afterClose": after_close, "from": start.isoformat(), "through": end.isoformat(),
              "indexSha256": search_digest, "candidates": len(candidates), "added": added,
              "pending": pending}
    encoded = json.dumps(report, ensure_ascii=False, indent=2).encode() + b"\n"
    archive_bytes(archive / f"result-{search_digest}.json", encoded)
    if if_due and all(item["sha256"] for item in pending):
        archive_bytes(checkpoint, encoded)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    today = datetime.now(SHANGHAI).date()
    parser.add_argument("--db", type=Path, required=True)
    parser.add_argument("--from", dest="start", type=date.fromisoformat, default=today - timedelta(days=9))
    parser.add_argument("--through", type=date.fromisoformat, default=today)
    parser.add_argument("--if-due", action="store_true")
    args = parser.parse_args()
    if not date(1990, 1, 1) <= args.start <= args.through <= today:
        parser.error("公告查询区间不在有效日期内")
    print(json.dumps(collect(args.db, args.start, args.through, if_due=args.if_due), ensure_ascii=False))


if __name__ == "__main__":
    main()
