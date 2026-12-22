"""Read-only queries for public exchange and statistical datasets."""
from __future__ import annotations

import csv
import io
import math
import json
import re
from datetime import date, datetime, timedelta
from functools import lru_cache
from urllib.parse import urljoin, urlsplit

import requests
import httpx
import ssl
from bs4 import BeautifulSoup

from . import announcement, config, public_samples
from .codes import InvalidCode, normalize_code
from .tdx_daily import read_day
from .envelope import basis, envelope, missing, now_iso
from .transport import CircuitOpen, HostNotAllowed, RateLimited, ResponseTooLarge, UpstreamError, UpstreamTimeout

BSE = "https://www.bse.cn/service/code_mapping.html"
HKEX = "https://www1.hkexnews.hk"
HK_STATEMENTS = {
    "income": re.compile(r"(?im)^ *(?:(?:condensed|interim|unaudited) +)*(?:consolidated +)?(?:income statement|statement of profit or loss(?: and other comprehensive income)?) *(?:\((?:continued|unaudited|audited)\))? *$"),
    "balance": re.compile(r"(?im)^ *(?:(?:condensed|interim|unaudited) +)*(?:consolidated +)?(?:balance sheet|statement of financial position) *(?:\((?:continued|unaudited|audited)\))? *$"),
    "cashflow": re.compile(r"(?im)^ *(?:(?:condensed|interim|unaudited) +)*(?:consolidated +)?(?:cash flow statement|statement of cash flows) *(?:\((?:continued|unaudited|audited)\))? *$"),
}
HK_FINANCIAL_CATEGORIES = re.compile(r"\b(?:Quarterly|Interim|Final) Results\b|\b(?:Annual Report|Interim.*Half-Year Report|Quarterly Report)\b", re.I)
FUTURES = {"SHFE", "INE", "CZCE", "CFFEX", "GFEX"}


class PublicDataError(ValueError):
    pass


def tls_hint(exc):
    # requests wraps OpenSSL errors in urllib3 reasons and positional arguments.
    stack=[exc]
    seen=set()
    generic=False
    while stack and len(seen)<24:
        item=stack.pop()
        if not isinstance(item,BaseException) or id(item) in seen:
            continue
        seen.add(id(item))
        if isinstance(item,ssl.SSLCertVerificationError):
            return "TLS 证书校验失败，请检查系统时间、证书信任链和代理配置"
        if isinstance(item,ssl.SSLEOFError) or (isinstance(item,ssl.SSLError)
                and getattr(item,"reason",None)=="UNEXPECTED_EOF_WHILE_READING"):
            return "TLS 连接意外中断，未收到完整响应，请检查网络或代理后重试"
        generic |= isinstance(item,(ssl.SSLError,requests.exceptions.SSLError))
        stack.extend([item.__cause__,getattr(item,"reason",None),*item.args[:4]])
    if generic:
        return "TLS 连接失败，请检查网络、代理或证书配置"


def failure_hint(exc):
    """Only fixed categories and numeric status codes may leave this boundary."""
    seen=set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        if isinstance(exc,CircuitOpen):
            return "该来源连续失败，已暂缓请求，请稍后再试"
        if isinstance(exc,RateLimited):
            return "查询频率受限，请稍后重试"
        if isinstance(exc,ResponseTooLarge):
            return "返回内容超出单次读取上限"
        if isinstance(exc,HostNotAllowed):
            return "该来源未在本机允许的查询范围内"
        if isinstance(exc,(requests.HTTPError,httpx.HTTPStatusError)):
            code=getattr(exc.response,"status_code",None)
            if type(code) is int and 400<=code<=599:
                if code==429:
                    return "请求受限（状态码 429），请降低查询频率后重试"
                return f"上游拒绝请求（状态码 {code}）" if code<500 else f"上游服务异常（状态码 {code}）"
        if hint:=tls_hint(exc):
            return hint
        if isinstance(exc,(requests.Timeout,httpx.TimeoutException,TimeoutError,UpstreamTimeout)):
            return "请求超时，请稍后重试"
        if isinstance(exc,(requests.exceptions.ProxyError,httpx.ProxyError)):
            return "代理连接失败，请检查代理设置"
        if isinstance(exc,(requests.ConnectionError,httpx.ConnectError)):
            return "连接失败，请检查网络或代理设置"
        if isinstance(exc,(KeyError,ValueError,IndexError,TypeError)):
            return "返回格式与预期不符，暂时无法解析"
        exc=exc.__cause__
    return "数据暂不可用，请稍后重试"


def get(url, params=None, *, accept=None):
    try:
        response = requests.get(
            url, params=params, timeout=(4, 12),
            headers={"User-Agent": "Chives research sample/1.0", **({"Accept": accept} if accept else {})},
        )
        response.raise_for_status()
        return response
    except requests.RequestException as exc:
        raise UpstreamError(f"public data request failed: {urlsplit(url).hostname}") from exc


def hk_code(value):
    text = str(value or "").strip().upper()
    match = re.fullmatch(r"(?:HK(\d{5})|(\d{5})(?:\.HK)?)", text)
    return (match[1] or match[2]) if match else None


def parse_bse_codes(html):
    rows = []
    for row in BeautifulSoup(html, "html.parser").select("tr"):
        cells = [cell.get_text(strip=True) for cell in row.select("td")]
        if len(cells) == 5 and re.fullmatch(r"\d{6}", cells[3]) and re.fullmatch(r"920\d{3}", cells[4]):
            rows.append(dict(name=cells[1], listed=cells[2], old_code=cells[3], code=cells[4] + ".BJ"))
    if not rows:
        raise UpstreamError("empty BSE mapping")
    return rows


def frame_records(frame):
    return json.loads(frame.to_json(orient="records", date_format="iso", force_ascii=False))


def hk_filings(code, start, end, count, title=""):
    lookup = get(HKEX + "/search/prefix.do", dict(lang="EN", type="A", name=code, market="SEHK", callback="callback"))
    payload = re.fullmatch(r"callback\((.*)\);?\s*", lookup.text, re.S)
    if not payload:
        raise UpstreamError("invalid HKEX code lookup")
    stock = next((r for r in json.loads(payload[1])["stockInfo"] if r["code"] == code), None)
    if stock is None:
        raise PublicDataError("港股现有证券名录未匹配该港股代码")
    result = get(HKEX + "/search/titleSearchServlet.do", dict(
        lang="EN", category=0, market="SEHK", stockId=stock["stockId"],
        fromDate=start.replace("-", ""), toDate=end.replace("-", ""),
        searchType=0, t1code=-2, t2Gcode=-2, t2code=-2, documentType=-2,
        title=title, rowRange=count, pageNo=1, sortDir=0, sortByOptions="DateTime",
    )).json()
    rows = []
    for row in json.loads(result["result"]):
        raw_url = row.get("FILE_LINK", "")
        if not raw_url.startswith("/listedco/"):
            continue
        published = datetime.strptime(row["DATE_TIME"], "%d/%m/%Y %H:%M").replace(tzinfo=config.CN_TZ).isoformat(timespec="minutes")
        rows.append(dict(
            id=row["NEWS_ID"], title=row["TITLE"], category=row["LONG_TEXT"],
            published_at=published, date=published[:10], url=urljoin(HKEX, raw_url),
        ))
    return stock["name"], int(result["recordCnt"]), rows


class PublicData:
    def __init__(self, gateway):
        self.gateway = gateway
        self._cached_pdf = lru_cache(maxsize=12)(self._hk_pdf_text)

    def _cached(self, key, load, ttl=1800):
        return self.gateway._cached("public|" + key, ttl, 86400 * 2, load)

    def _read(self, fn):
        try:
            return fn()
        except (ValueError, KeyError, TypeError, IndexError, OverflowError) as exc:
            if isinstance(exc, PublicDataError):
                raise
            raise UpstreamError("invalid public dataset response") from exc

    def bse_codes(self):
        return self._cached("bse_codes", lambda: self._data(
            BSE, self._read(lambda: parse_bse_codes(get(BSE).content)),
            effective_date="2025-10-09",
        ), ttl=86400)

    def resolve_bse(self, digits):
        mapping = self.bse_codes()
        return next((r["code"] for r in mapping["data"]["rows"] if r["old_code"] == digits), None)

    def hk_announcements(self, args):
        code = hk_code(args.get("code"))
        today = self.gateway.now().date()
        start = self.gateway._parse_date(args.get("start"), "start") if args.get("start") else today - timedelta(days=89)
        end = self.gateway._parse_date(args.get("end"), "end") if args.get("end") else today
        limit = self.gateway._parse_int(args.get("limit"), "limit", 1, 100, 20)
        offset = self.gateway._parse_int(args.get("offset"), "offset", 0, 99, 0)
        if not code or not start <= end <= today or (end - start).days > 366 or offset + limit > 100:
            raise PublicDataError("请使用港股代码、最多 366 天区间和前 100 条公告")
        if args.get("category"):
            raise PublicDataError("港股公告请按日期和证券代码查询")
        def load():
            name, total, rows = hk_filings(code, start.isoformat(), end.isoformat(), offset + limit)
            selected = rows[offset:offset + limit]
            return envelope("ok", as_of=now_iso(self.gateway.now()), data=dict(
                code=code + ".HK", name=name, total=total, count=len(selected), offset=offset,
                next_offset=offset + limit if offset + limit < min(total, 100) and selected else None,
                truncated=total > 100, announcements=selected, source_url=HKEX + "/search/titlesearch.xhtml",
                untrusted_text=True,
            ))
        return self._cached(f"hk_filings|{code}|{start}|{end}|{offset}|{limit}", lambda: self._read(load))

    def _hk_pdf_text(self, url):
        executable = announcement.pdftotext_path()
        if not executable:
            raise PublicDataError("未检测到 PDF 文字提取程序，请按公告链接查看原文")
        try:
            pdf_url = announcement.resolve_pdf_url(url)
            with requests.get(pdf_url, stream=True, allow_redirects=False, timeout=(4, 7)) as response:
                if response.status_code != 200:
                    raise UpstreamError("financial filing download failed")
                body = bytearray()
                deadline = self.gateway.clock() + 8
                for chunk in response.iter_content(65536):
                    body.extend(chunk)
                    if len(body) > announcement.MAX_PDF_BYTES or self.gateway.clock() > deadline:
                        raise UpstreamError("financial filing exceeded download budget")
            if not body.startswith(b"%PDF-"):
                raise UpstreamError("financial filing is not a PDF")
            return announcement.extract_pdf_text(bytes(body), executable=executable, max_chars=1_200_000)
        except (requests.RequestException, announcement.InvalidAnnouncementUrl, announcement.PdfExtractionError) as exc:
            raise UpstreamError("public financial filing could not be read") from exc

    def _hk_financial_filings(self, code, start, end):
        def load():
            filings = {}
            name = code
            for title in ("results", ""):
                try:
                    name, _, rows = hk_filings(code, start, end, 100, title=title)
                except UpstreamError:
                    continue
                for row in rows:
                    if HK_FINANCIAL_CATEGORIES.search(row["category"]):
                        filings[row["id"]] = row
            if not filings:
                raise UpstreamError("no published financial filings found")
            return self._data(HKEX + "/search/titlesearch.xhtml",
                              sorted(filings.values(), key=lambda row: row["published_at"], reverse=True), name=name)
        return self._cached(f"hk_financial_filings|{code}|{end}", load, ttl=3600)

    def hk_financials(self, args):
        code = hk_code(args.get("code"))
        statement = args.get("statement", "indicators")
        periods = self.gateway._parse_int(args.get("periods"), "periods", 1, 12, 4)
        if not code or statement not in HK_STATEMENTS:
            raise PublicDataError("港股财报请选择 income、balance 或 cashflow")
        def load():
            today = self.gateway.now().date()
            start = (today - timedelta(days=364)).isoformat()
            deadline = self.gateway.clock() + 22
            disclosure = self._hk_financial_filings(code, start, today.isoformat())
            filings = disclosure["data"]["rows"]
            name = disclosure["data"]["name"]
            selected = []
            used_days = set()
            for filing in filings[:8]:
                if len(selected) >= min(4, periods) or (selected and self.gateway.clock() > deadline):
                    break
                if filing["date"] in used_days:
                    continue
                try:
                    url = filing["url"]
                    pdf = self.gateway.flight.run("hk_pdf_text|" + url, lambda: self._cached_pdf(url))
                except UpstreamError:
                    continue
                pages = pdf.text.split("\f")
                for index, page in enumerate(pages):
                    if not HK_STATEMENTS[statement].search(page):
                        continue
                    excerpts = [page.strip()]
                    for following in pages[index + 1:index + 4]:
                        if any(pattern.search(following) for key, pattern in HK_STATEMENTS.items() if key != statement):
                            break
                        if re.search(r"(?im)^ *(?:(?:condensed|interim) +)?(?:consolidated +)?(?:statement of changes in equity|notes to (?:the )?.*financial statements|statement of comprehensive income) *(?:\((?:continued|unaudited|audited)\))? *$", following):
                            break
                        if following.strip():
                            excerpts.append(following.strip())
                    selected.append(dict(
                        **filing, pages=list(range(index + 1, index + len(excerpts) + 1)),
                        text="\n\f\n".join(excerpts)[:14_000],
                    ))
                    used_days.add(filing["date"])
                    break
            gaps = ([missing("periods", "只返回成功定位表头的发行人原文，其他报告可按公告链接查看")]
                    if len(selected) < periods else [])
            return envelope("partial" if gaps else "ok", as_of=(selected or filings)[0]["date"], stale=disclosure["stale"], data=dict(
                code=code + ".HK", name=name, statement=statement, count=len(selected), periods=selected,
                filings=[{k: row[k] for k in ("title", "date", "url")} for row in filings[:8]],
                source_url=HKEX + "/search/titlesearch.xhtml", untrusted_text=True,
            ), missing_items=gaps)
        return self._cached(f"hk_official_finance|{code}|{statement}|{periods}", lambda: self._read(load), ttl=3600)

    def _data(self, url, rows, *, as_of=None, **details):
        if not rows:
            raise UpstreamError("no observations")
        return envelope("ok", as_of=as_of or now_iso(self.gateway.now()), data=dict(
            source_url=url, count=len(rows), rows=rows, **details,
        ))

    def series(self, args):
        dataset = args.get("dataset")
        limit = self.gateway._parse_int(args.get("limit"), "limit", 1, 100, 10)
        code = str(args.get("code") or "").strip().upper()
        market = str(args.get("market") or "").strip().upper()
        day = self.gateway._parse_date(args.get("date"), "date") if args.get("date") else None
        loaders = {
            "sec_filings": lambda: self._sec_filings(code, limit),
            "fred": lambda: self._fred(code, limit),
            "yahoo_daily": lambda: self._yahoo(code, limit),
            "zhihu": lambda: self._community("zhihu", str(args.get("code") or "").strip(), limit),
            "xueqiu": lambda: self._community("xueqiu", str(args.get("code") or "").strip(), limit),
            "bse_codes": lambda: self._bse_lookup(code, limit),
            "cn_stock_eod": lambda: self._tdx(code, self._trading_day(day)),
            "hk_southbound": lambda: self._southbound(code, self._trading_day(day), limit),
            "cn_futures_daily": lambda: self._futures(market, code, self._trading_day(day), limit),
            "sge_gold": lambda: self._gold(code, limit),
            "eia_petroleum": lambda: self._eia(code, limit),
            "cftc_positions": lambda: self._cftc(code, limit),
            "wb_commodity": lambda: self._pink(code, limit),
            "hk_retail_property": lambda: self._rvd(limit),
            "us_house_prices": lambda: self._fhfa(code, limit),
            "us_housing_starts": lambda: self._census_starts(limit),
            "cn_property_activity": lambda: self._nbs_property(),
            "bis_house_prices": lambda: self._bis(code, limit),
            "hk_hibor": lambda: self._hkma(limit),
            "world_bank_wdi": lambda: self._wdi(market, code, limit),
            "ecb_fx": lambda: self._ecb(code, limit),
            "us_cpi": lambda: self._bls(limit),
            "us_sofr": lambda: self._sofr(limit),
            "us_treasury_curve": lambda: self._treasury(limit),
            "oecd_house_prices": lambda: self._oecd(code, limit),
            "eurostat_hicp": lambda: self._eurostat(limit),
        }
        if not isinstance(dataset, str) or dataset not in loaders:
            raise PublicDataError("请选择受支持的公开数据集")
        if day and dataset not in {"cn_futures_daily", "hk_southbound", "cn_stock_eod"}:
            raise PublicDataError("此序列按最近期数查询，无需 date")
        sample = public_samples.sample_key(dataset, code, market, day, limit)

        def load():
            result = self._read(loaders[dataset])
            if sample:
                public_samples.retain(sample, result, self.gateway.now())
            return result

        try:
            result = self._cached(
                f"{dataset}|{code}|{market}|{day or self.gateway.now().date()}|{limit}", load,
            )
            if sample and result.get("stale"):
                return envelope("partial", data=result["data"], as_of=result["as_of"], stale=True,
                                missing_items=[missing("latest", "本次刷新未成功")],
                                basis_items=[basis("freshness", "仅供历史参考，不可作为实时数据。")])
            return result
        except UpstreamError as exc:
            hint = failure_hint(exc)
            fallback = public_samples.previous(sample, self.gateway.now(), hint)
            if fallback:
                return fallback
            if isinstance(exc, UpstreamTimeout):
                raise
            raise PublicDataError(f"{dataset} · {hint}") from None

    def _sec_filings(self, code, limit):
        if not re.fullmatch(r"[0-9]{1,10}", code):
            raise PublicDataError("请填写 SEC 公司 CIK 数字编号")
        url = f"https://data.sec.gov/submissions/CIK{code.zfill(10)}.json"
        table = get(url).json()["filings"]["recent"]
        columns = [table[key] for key in ("form","accessionNumber","primaryDocument","filingDate","reportDate")]
        if not all(isinstance(column,list) for column in columns):
            raise UpstreamError("invalid filing columns")
        rows = []
        filings = sorted(zip(*columns,strict=True),key=lambda item: date.fromisoformat(item[3]),reverse=True)
        for form, accession, filename, filed, report in filings[:limit]:
            if (not isinstance(form,str) or not form.strip()
                    or not re.fullmatch(r"[0-9]+(?:-[0-9]+)*",accession)
                    or not isinstance(filename, str)
                    or any(part in {".", ".."} or not re.fullmatch(r"[A-Za-z0-9._-]+", part)
                           for part in filename.split("/"))
                    or date.fromisoformat(filed).isoformat()!=filed):
                raise UpstreamError("invalid filing")
            rows.append(dict(form=form, accession=accession, date=filed, report=report,
                url=f"https://www.sec.gov/Archives/edgar/data/{int(code)}/{accession.replace('-', '')}/{filename}"))
        return self._data(url, rows, as_of=rows[0]["date"] if rows else None,
                          code=code, untrusted_text=True)

    def _fred(self, code, limit):
        import asyncio
        from chives_builtin.market import macro_series
        if code not in {"DGS3MO","DGS2","DGS5","DGS10","DGS30","FEDFUNDS","CPIAUCSL","UNRATE","GDP"}:
            raise PublicDataError("请选择可用的 FRED 指标，如 DGS10")
        try:
            data = asyncio.run(macro_series(code, start=self.gateway.now().date()-timedelta(days=3650), end=self.gateway.now().date()))
        except Exception as exc:
            raise UpstreamError("FRED 暂不可用") from exc
        rows=data["observations"][-limit:]
        return self._data(data["source"], rows, as_of=rows[-1]["date"] if rows else None, series=code, unit=data["unit"])

    def _yahoo(self, code, limit):
        import yfinance
        if not re.fullmatch(r"[A-Z0-9^][A-Z0-9.^=-]{0,19}", code):
            raise PublicDataError("请提供 Yahoo 证券代码")
        try:
            stock = yfinance.Ticker(code)
            frame = stock.history(period="1y", interval="1d", auto_adjust=False, timeout=12)
            metadata = stock.history_metadata
            rows = [dict(date=idx.date().isoformat(), close=float(row["Close"]), adjusted=float(row["Adj Close"]))
                    for idx, row in frame.dropna(subset=["Close","Adj Close"]).tail(limit).iterrows()]
            return self._data(f"https://finance.yahoo.com/quote/{code}/history/", rows,
                currency=metadata.get("currency"), timezone=metadata.get("exchangeTimezoneName"))
        except Exception as exc:
            raise UpstreamError("Yahoo Finance 暂不可用") from exc

    def _community(self, source, query, limit):
        import asyncio
        from chives_builtin.firecrawl import search_community
        if not query or len(query)>200:
            raise PublicDataError("请用 code 提供 1 至 200 字的公开检索词")
        try:
            result = asyncio.run(search_community(source,query,min(10,limit)))
        except Exception as exc:
            raise UpstreamError("公开搜索索引暂不可用") from exc
        return self._data(f"https://{source}.com/",result["results"],coverage=result["coverage"],untrusted_text=True)

    def _trading_day(self, day):
        today = self.gateway.now().date()
        if day is None or day > today:
            raise PublicDataError("请提供已结束交易日的 date（YYYY-MM-DD）")
        return day

    def _bse_lookup(self, code, limit):
        mapping = self.bse_codes()
        rows = mapping["data"]["rows"]
        if code:
            rows = [r for r in rows if code in {r["code"], r["code"][:6], r["old_code"], r["name"].upper()}]
        if not rows:
            raise PublicDataError("官方存量代码对照表中没有该证券")
        return envelope("ok", as_of=mapping["as_of"], stale=mapping["stale"], data=dict(
            source_url=BSE, effective_date="2025-10-09", total=len(rows), count=min(len(rows), limit), rows=rows[:limit],
        ))

    def _tdx(self, code, day):
        try:
            security = normalize_code(code)
        except InvalidCode as exc:
            raise PublicDataError(str(exc)) from exc
        if security.is_legacy_bj and day >= date(2025, 10, 9):
            resolved = self.resolve_bse(security.digits)
            if not resolved:
                raise PublicDataError("旧码暂无已核验的现用证券")
            security = normalize_code(resolved)
        url = f"https://www.tdx.com.cn/products/data/data/g4day/{day:%Y%m%d}.zip"
        row = read_day(get(url).content, day, security)
        if row is None:
            raise PublicDataError("指定交易日盘后包未含该证券的有价记录")
        return self._data(url, [row], as_of=day.isoformat(), basis="沪深北盘后未复权数据；成交量单位为股，成交额单位为元")

    def _southbound(self, code, day, limit):
        ticker = hk_code(code)
        if code and not ticker:
            raise PublicDataError("请提供港股代码，例如 00700.HK")
        url = f"https://www.hkex.com.hk/eng/csm/DailyStat/data_tab_daily_{day:%Y%m%d}e.js"
        raw = get(url).text
        blocks = json.loads(raw[raw.index("["):raw.rindex("]") + 1])
        rows = []
        for block in blocks:
            if block["market"] not in ("SSE Southbound", "SZSE Southbound") or block["date"] != day.isoformat():
                continue
            for item in block["content"]:
                table = item.get("table") or {}
                columns = (table.get("schema") or [[]])[0]
                values = [r["td"][0] for r in table.get("tr", [])]
                if table.get("classname") == "tradingTable" and not ticker:
                    records = [dict(zip(columns, [cells[0] for cells in values]))]
                    multiplier = 1_000_000
                elif table.get("classname") == "top10Table" and ticker:
                    records = [dict(zip(columns, cells)) for cells in values if len(cells) == len(columns)]
                    records = [r for r in records if str(r.get("Stock Code", "")).zfill(5) == ticker]
                    multiplier = 1
                else:
                    continue
                for record in records:
                    rows.append(dict(
                        channel=block["market"], code=ticker + ".HK" if ticker else None,
                        buy_hkd=round(float(record["Buy Turnover"].replace(",", "")) * multiplier, 2),
                        sell_hkd=round(float(record["Sell Turnover"].replace(",", "")) * multiplier, 2),
                        total_hkd=round(float(record["Total Turnover"].replace(",", "")) * multiplier, 2),
                    ))
        if not rows:
            raise PublicDataError("该日没有可读南向记录；个股查询仅覆盖交易所发布的各通道前十活跃股")
        return self._data(url, rows[:limit], as_of=day.isoformat(), basis="南向实际成交额 HKD，按沪港通与深港通分别报告")

    def _futures(self, market, code, day, limit):
        import akshare as ak

        urls = {
            "SHFE": "https://www.shfe.com.cn/reports/tradedata/dailyandweeklydata/",
            "INE": "https://www.ine.cn/reports/tradedata/dailyandweeklydata/",
            "CZCE": "https://www.czce.com.cn/cn/jysj/mrhq/H770301index_1.htm",
            "CFFEX": "http://www.cffex.com.cn/rtj/",
            "GFEX": "https://www.gfex.com.cn/gfex/rihq/hqsj_tjsj.shtml",
        }
        if market not in FUTURES:
            raise PublicDataError("可查 SHFE、INE、CZCE、CFFEX、GFEX 的交易所日表")
        frame = getattr(ak, "futures_daily_" + market.lower())(date=f"{day:%Y%m%d}")
        frame = frame.loc[frame.date.astype(str).eq(f"{day:%Y%m%d}")]
        if code:
            frame = frame.loc[frame.symbol.str.upper().eq(code) | frame.variety.str.upper().eq(code)]
        cols = ["symbol", "open", "high", "low", "close", "settle", "pre_settle", "volume", "open_interest"]
        rows = frame_records(frame[cols].head(limit).replace("", None))
        return self._data(urls[market], rows, as_of=day.isoformat(), exchange=market,
                          basis="人民币报价，计价单位随合约规格；成交与持仓按交易所原口径")

    def _gold(self, code, limit):
        import akshare as ak

        names = {"AU99.99": "Au99.99", "AU(T+D)": "Au(T+D)", "AU100G": "Au100g"}
        if code and code not in names:
            raise PublicDataError("可查 Au99.99、Au(T+D) 或 Au100g")
        symbol = names.get(code, "Au99.99")
        frame = ak.spot_hist_sge(symbol=symbol).sort_values("date").tail(limit)
        rows = frame_records(frame)
        for row in rows:
            row["date"] = row["date"][:10]
        return self._data("https://www.sge.com.cn/sjzx/mrhq", rows, as_of=rows[-1]["date"],
                          symbol=symbol, unit="CNY/克")

    def _eia(self, code, limit):
        import pandas as pd

        codes = {"WTI": ("RWTCd", "USD/桶"), "BRENT": ("RBRTEd", "USD/桶"), "CRUDE_STOCKS": ("WCESTUS1w", "千桶")}
        if code not in codes:
            raise PublicDataError("请选择 WTI、BRENT 或 CRUDE_STOCKS")
        series, unit = codes[code]
        url = f"https://www.eia.gov/dnav/pet/hist_xls/{series}.xls"
        frame = pd.read_excel(io.BytesIO(get(url).content), sheet_name="Data 1", skiprows=2, engine="xlrd")
        if frame.shape[1] != 2:
            raise UpstreamError("unexpected EIA worksheet")
        frame.columns = ["date", "value"]
        rows = frame_records(frame.dropna().sort_values("date").tail(limit))
        for row in rows:
            row["date"] = row["date"][:10]
        return self._data(url, rows, as_of=rows[-1]["date"], series=code, unit=unit)

    def _cftc(self, code, limit):
        if not re.fullmatch(r"[A-Z0-9]{6}", code):
            raise PublicDataError("请提供 CFTC 六位合约市场代码，例如 WTI 067651")
        url = "https://publicreporting.cftc.gov/resource/6dca-aqww.json"
        fallback = False
        try:
            response = get(url, {
                "cftc_contract_market_code": code, "$limit": limit,
                "$order": "report_date_as_yyyy_mm_dd DESC",
                "$select": "cftc_contract_market_code,market_and_exchange_names,report_date_as_yyyy_mm_dd,open_interest_all,noncomm_positions_long_all,noncomm_positions_short_all,comm_positions_long_all,comm_positions_short_all",
            })
            rows = response.json()
        except UpstreamError as exc:
            cause = exc.__cause__
            if not isinstance(cause, requests.RequestException):
                raise
            if isinstance(cause, requests.HTTPError) and cause.response is not None and cause.response.status_code == 429:
                raise
            response, rows = self._cftc_latest_report(code)
            fallback = True
        if not isinstance(rows, list) or not rows:
            raise UpstreamError("no CFTC observations")
        key = "report_date_as_yyyy_mm_dd"
        for record in rows:
            if not isinstance(record, dict) or record.get("cftc_contract_market_code") != code:
                raise UpstreamError("unexpected CFTC market")
            stamp = record[key]
            if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T.*)?", stamp):
                raise UpstreamError("invalid CFTC date")
            datetime.fromisoformat(stamp)
            for field in ("open_interest_all","noncomm_positions_long_all","noncomm_positions_short_all",
                          "comm_positions_long_all","comm_positions_short_all"):
                number = record.get(field)
                if number is None and field != "open_interest_all":
                    continue
                if not re.fullmatch(r"[0-9]+(?:\.0+)?", str(number)):
                    raise UpstreamError("invalid CFTC contracts")
        rows = sorted(rows, key=lambda row: row[key][:10], reverse=True)[:limit]
        result = self._data(response.url, rows, as_of=rows[0][key][:10],
                            basis="CFTC Legacy 仅期货、周度，日期为持仓观察日，单位为合约")
        if fallback and limit > len(rows):
            return envelope("partial", as_of=result["as_of"], data=result["data"],
                            missing_items=[missing("history", "官方周报仅提供最近一期")])
        return result

    def _cftc_latest_report(self, code):
        url = "https://www.cftc.gov/dea/newcot/deafut.txt"
        response = get(url)
        rows = []
        for fields in csv.reader(io.StringIO(response.text)):
            if len(fields) < 13 or fields[3].strip() != code:
                continue
            rows.append(dict(
                market_and_exchange_names=fields[0].strip(),
                report_date_as_yyyy_mm_dd=date.fromisoformat(fields[2].strip()).isoformat(),
                cftc_contract_market_code=code,
                open_interest_all=fields[7].strip(),
                noncomm_positions_long_all=fields[8].strip(),
                noncomm_positions_short_all=fields[9].strip(),
                comm_positions_long_all=fields[11].strip(),
                comm_positions_short_all=fields[12].strip(),
            ))
        if len(rows) != 1:
            raise UpstreamError("expected one CFTC weekly observation")
        return response, rows

    def _pink(self, code, limit):
        import pandas as pd

        url = "https://thedocs.worldbank.org/en/doc/74e8be41ceb20fa0da750cda2f6b9e4e-0050012026/related/CMO-Historical-Data-Monthly.xlsx"
        frame = pd.read_excel(io.BytesIO(get(url).content), sheet_name="Monthly Prices", header=4, engine="openpyxl")
        selected = next((c for c in frame.columns[1:] if str(c).upper() == code), None)
        if selected is None:
            raise PublicDataError("请使用世界银行品种名，例如 GOLD、COPPER 或 CRUDE OIL, BRENT")
        series = frame.iloc[:, [0, frame.columns.get_loc(selected)]].copy()
        series.columns = ["period", "value"]
        units = series.iloc[0]["value"]
        series = series.loc[series.period.astype(str).str.fullmatch(r"\d{4}M\d{2}")].copy()
        series["value"] = pd.to_numeric(series["value"], errors="coerce")
        rows = frame_records(series.dropna().tail(limit))
        return self._data(url, rows, as_of=rows[-1]["period"].replace("M", "-"), series=selected, unit=str(units))

    def _rvd(self, limit):
        import pandas as pd

        url = "https://www.rvd.gov.hk/doc/en/statistics/his_data_12.xls"
        frame = pd.read_excel(io.BytesIO(get(url).content), sheet_name=0, header=None, engine="xlrd")
        if "PRIVATE  RETAIL" not in str(frame.iloc[2, 0]).upper() or "1999" not in str(frame.iloc[3, 0]):
            raise UpstreamError("changed property dataset layout")
        values = frame.iloc[7:, [1, 5, 9, 14]].copy()
        values.columns = ["year", "month", "rent_index", "price_index"]
        values["year"] = pd.to_numeric(values["year"], errors="coerce").ffill()
        values["month"] = pd.to_numeric(values["month"], errors="coerce")
        values = values.loc[values.month.between(1, 12)].copy()
        values["period"] = values.year.astype(int).astype(str) + "-" + values.month.astype(int).astype(str).str.zfill(2)
        for name in ("rent_index", "price_index"):
            values[name] = pd.to_numeric(values[name], errors="coerce")
        rows = frame_records(values[["period", "rent_index", "price_index"]].dropna(how="all", subset=["rent_index", "price_index"]).tail(limit))
        return self._data(url, rows, as_of=rows[-1]["period"], base="1999=100", segment="香港私人零售物业")

    def _fhfa(self, code, limit):
        url = "https://www.fhfa.gov/hpi/download/monthly/hpi_master.csv"
        records = csv.DictReader(get(url).text.splitlines())
        rows = [
            dict(period=f"{r['yr']}-{int(r['period']):02}", value=float(r["index_nsa"]), geography=r["place_name"])
            for r in records
            if r["frequency"] == "monthly" and r["hpi_flavor"] == "purchase-only"
            and r["place_id"] == (code or "USA") and r["index_nsa"] not in ("", ".", "NA")
        ]
        rows.sort(key=lambda row: row["period"])
        return self._data(url, rows[-limit:], as_of=rows[-1]["period"], basis="仅购房交易、未经季节调整")

    def _census_starts(self, limit):
        import pandas as pd

        url = "https://www.census.gov/construction/nrc/xls/starts_cust.xlsx"
        frame = pd.read_excel(io.BytesIO(get(url).content), sheet_name="Not Seasonally Adjusted", header=None, engine="openpyxl")
        if frame.iloc[4, 1] != "United States" or frame.iloc[5, 1] != "Total":
            raise UpstreamError("changed housing starts workbook")
        data = frame.iloc[6:, :2].copy()
        data.columns = ["period", "value"]
        data["period"] = pd.to_datetime(data.period, errors="coerce").dt.strftime("%Y-%m")
        data["value"] = pd.to_numeric(data.value, errors="coerce")
        rows = frame_records(data.dropna().sort_values("period").tail(limit))
        return self._data(url, rows, as_of=rows[-1]["period"], unit="千套",
                          basis="美国私人住宅新开工套数，月度未季调")

    def _nbs_property(self):
        index = "https://www.stats.gov.cn/sj/zxfb/"
        title_pattern = re.compile(r"(\d{4})年(?:1[—－-])?(\d{1,2})月份全国房地产市场基本情况")
        for page in (index, index + "index_1.html", index + "index_2.html"):
            links = BeautifulSoup(get(page).content, "html.parser").select("a[href]")
            matches = []
            for link in links:
                period = title_pattern.fullmatch(link.get_text(strip=True))
                url = urljoin(index, link["href"])
                if period and re.fullmatch(r"https://www\.stats\.gov\.cn/sj/zxfb/\d{6}/t\d{8}_\d+\.html", url):
                    matches.append((int(period[1]), int(period[2]), url))
            if matches:
                break
        else:
            raise UpstreamError("missing statistics release in official index")
        year, month, url = max(matches)
        keys = {
            "房地产开发投资": ("development_investment", "亿元"),
            "房屋新开工面积": ("new_starts", "万平方米"),
            "房屋竣工面积": ("completions", "万平方米"),
            "新建商品房销售面积": ("new_commercial_sales", "万平方米"),
            "商品房待售面积": ("commercial_inventory", "万平方米"),
            "房地产开发企业本年到位资金": ("developer_funding", "亿元"),
        }
        rows = []
        for table in BeautifulSoup(get(url).content, "html.parser").select("table"):
            if "新建商品房销售面积" not in table.get_text(" ", strip=True):
                continue
            for tr in table.select("tr"):
                cells = [cell.get_text(strip=True) for cell in tr.find_all(["td", "th"], recursive=False)]
                if len(cells) != 3:
                    continue
                label, value, yoy = cells
                for name, (field, unit) in keys.items():
                    if label == f"{name}（{unit}）":
                        rows.append(dict(
                            indicator=field, name=name, value=float(value.replace(",", "")), unit=unit,
                            year_on_year_pct=float(yoy), period_basis="月末存量" if field == "commercial_inventory" else "年初至报告期累计",
                        ))
            if rows:
                break
        if len(rows) != len(keys):
            raise UpstreamError("real estate release is missing expected indicators")
        return self._data(url, rows, as_of=f"{year}-{month:02}", publication_date=datetime.strptime(urlsplit(url).path.split("/")[-1][1:9], "%Y%m%d").date().isoformat())

    def _bis(self, code, limit):
        from xml.etree import ElementTree

        if not re.fullmatch(r"[A-Z]{2}", code):
            raise PublicDataError("请提供 BIS 两位经济体代码，例如 CN、HK 或 US")
        url = f"https://stats.bis.org/api/v1/data/BIS,WS_SPP,1.0/Q.{code}.N.628"
        response = get(url, {"lastNObservations": limit})
        try:
            root = ElementTree.fromstring(response.content)
        except ElementTree.ParseError as exc:
            raise UpstreamError("invalid BIS observation response") from exc
        rows = [
            dict(period=r.attrib["TIME_PERIOD"], value=float(r.attrib["OBS_VALUE"]))
            for r in root.iter() if r.tag.rsplit("}", 1)[-1] == "Obs" and r.get("OBS_VALUE")
        ]
        rows.sort(key=lambda row: row["period"])
        return self._data(response.url, rows, as_of=rows[-1]["period"], economy=code, basis="季度住宅价格名义指数，2010=100")

    def _hkma(self, limit):
        url = "https://api.hkma.gov.hk/public/market-data-and-statistics/monthly-statistical-bulletin/er-ir/hk-interbank-ir-daily"
        response = get(url, {"segment": "hibor.fixing", "pagesize": limit,
                             "sortby": "end_of_day", "sortorder": "desc"})
        body = response.json()
        if body["header"]["success"] is not True:
            raise UpstreamError("HKMA rejected data request")
        records = body["result"]["records"]
        if not isinstance(records, list) or not records:
            raise UpstreamError("HKMA returned no observations")
        tenors = ("ir_overnight", "ir_1w", "ir_1m", "ir_3m", "ir_6m", "ir_9m", "ir_12m")
        for record in records:
            if not isinstance(record, dict):
                raise UpstreamError("invalid HKMA observation")
            rates = [record[k] for k in tenors if record.get(k) is not None]
            if not rates or any(type(rate) not in (int, float) or not math.isfinite(rate) for rate in rates):
                raise UpstreamError("HKMA returned no fixing rates")
            if date.fromisoformat(record["end_of_day"]).isoformat() != record["end_of_day"]:
                raise UpstreamError("invalid HKMA observation date")
        rows = sorted(records, key=lambda row: row["end_of_day"], reverse=True)[:limit]
        return self._data(response.url, rows, as_of=rows[0]["end_of_day"], unit="%",
                          segment="hibor.fixing", basis="港元银行同业拆息定盘利率，年率，按数据所属日列示")

    def _wdi(self, market, code, limit):
        if not re.fullmatch(r"[A-Z]{3}", market) or not re.fullmatch(r"[A-Z][A-Z0-9.]{2,35}", code):
            raise PublicDataError("请提供 World Bank 经济体与指标，例如 CHN、NY.GDP.MKTP.CD")
        url = f"https://api.worldbank.org/v2/country/{market}/indicator/{code}"
        response = get(url, {"format": "json", "per_page": min(100, limit + 15)})
        meta, data = response.json()
        rows = [dict(period=r["date"], value=r["value"]) for r in data if r["value"] is not None][:limit]
        return self._data(response.url, rows, as_of=rows[0]["period"], indicator=data[0]["indicator"]["value"],
                          economy=data[0]["country"]["value"], updated=meta.get("lastupdated"))

    def _ecb(self, code, limit):
        if not re.fullmatch(r"[A-Z]{3}", code):
            raise PublicDataError("请提供汇率币种，例如 USD")
        url = f"https://data-api.ecb.europa.eu/service/data/EXR/D.{code}.EUR.SP00.A"
        response = get(url, {"lastNObservations": limit, "format": "csvdata"})
        rates = {}
        for record in csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))):
            if any(record.get(field, expected) != expected for field, expected in (
                    ("CURRENCY", code), ("CURRENCY_DENOM", "EUR"), ("FREQ", "D"))):
                raise UpstreamError("unexpected ECB series")
            if record["OBS_VALUE"] == "":
                continue
            day = date.fromisoformat(record["TIME_PERIOD"]).isoformat()
            rate = float(record["OBS_VALUE"])
            if not math.isfinite(rate) or rate <= 0 or rates.get(day, rate) != rate:
                raise UpstreamError("invalid ECB observation")
            rates[day] = rate
        rows = [dict(date=day, value=rates[day]) for day in sorted(rates)[-limit:]]
        return self._data(response.url, rows, as_of=rows[-1]["date"], unit=f"{code}/EUR")

    def _bls(self, limit):
        url = "https://api.bls.gov/publicAPI/v2/timeseries/data/CUUR0000SA0"
        result = get(url, {"latest": "true"}).json()
        if result["status"] != "REQUEST_SUCCEEDED":
            raise UpstreamError("BLS rejected data request")
        rows = [dict(period=r["year"] + "-" + r["period"][1:], value=float(r["value"]))
                for r in result["Results"]["series"][0]["data"] if r["period"] != "M13"][:limit]
        return self._data(url, rows, as_of=rows[0]["period"], basis="美国 CPI-U 最新公布值，全项目、未季调、1982–84=100")

    def _sofr(self, limit):
        url = f"https://markets.newyorkfed.org/api/rates/secured/sofr/last/{limit}.json"
        rows = get(url).json()["refRates"]
        return self._data(url, rows, as_of=rows[0]["effectiveDate"], unit="%")

    def _treasury(self, limit):
        from xml.etree import ElementTree

        today = self.gateway.now().date()
        url = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml"
        rows = []
        # The first few days of a month may have no observations yet.
        for month in (today, today.replace(day=1) - timedelta(days=1)):
            response = get(url, dict(data="daily_treasury_yield_curve", field_tdr_date_value_month=f"{month:%Y%m}"))
            try:
                doc = ElementTree.fromstring(response.content)
            except ElementTree.ParseError as exc:
                raise UpstreamError("invalid Treasury curve response") from exc
            for item in doc.iter():
                if item.tag.rsplit("}", 1)[-1] != "properties":
                    continue
                fields = {c.tag.rsplit("}", 1)[-1]: c.text for c in item}
                rows.append(dict(date=fields["NEW_DATE"][:10], **{
                    key.removeprefix("BC_").lower(): float(value)
                    for key, value in fields.items() if key.startswith("BC_") and value not in (None, "")
                }))
            if len(rows) >= limit:
                break
        rows.sort(key=lambda row: row["date"])
        return self._data(url, rows[-limit:], as_of=rows[-1]["date"], unit="%", basis="财政部每日名义国债平价收益率")

    def _oecd(self, code, limit):
        if not re.fullmatch(r"[A-Z]{3}", code):
            raise PublicDataError("请提供三位经济体代码，例如 USA")
        url = "https://sdmx.oecd.org/public/rest/data/OECD.ECO.MPD,DSD_AN_HOUSE_PRICES@DF_HOUSE_PRICES,1.0/."
        year = self.gateway.now().year
        response = get(url, {"startPeriod": f"{year - 2}-Q1"}, accept="text/csv")
        rows = [
            dict(period=r["TIME_PERIOD"], value=float(r["OBS_VALUE"]), base=r["BASE_PER"], adjustment=r["ADJUSTMENT"])
            for r in csv.DictReader(response.text.splitlines())
            if r["REF_AREA"] == code and r["FREQ"] == "Q" and r["MEASURE"] == "HPI" and r["OBS_VALUE"]
        ]
        rows.sort(key=lambda row: row["period"])
        return self._data(response.url, rows[-limit:], as_of=rows[-1]["period"], economy=code,
                          basis="OECD 季度名义房价指数；基期和季调状态随记录返回")

    def _eurostat(self, limit):
        url = "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr"
        response = get(url, {"freq": "M", "unit": "I25", "coicop18": "TOTAL", "geo": "EA21", "lastTimePeriod": limit})
        response_data = response.json()
        if response_data["id"][-1] != "time" or any(n != 1 for n in response_data["size"][:-1]):
            raise UpstreamError("unexpected Eurostat dimensions")
        periods = response_data["dimension"]["time"]["category"]["index"]
        values = response_data["value"]
        rows = [dict(period=period, value=values[str(i)]) for period, i in periods.items() if str(i) in values]
        rows.sort(key=lambda row: row["period"])
        return self._data(response.url, rows[-limit:], as_of=rows[-1]["period"], unit="2025=100",
                          basis="欧元区 21 国全项目调和消费价格指数")
