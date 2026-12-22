"""`company_risk`: ST status and delisting-list membership for A-share codes.

Everything here is derived from the exchanges' own lists: the current listing names (an "ST" or "*ST"
prefix is the exchange's marker) and the Shanghai / Shenzhen delisted-company lists. Reasons, regulatory
actions and violations are deliberately reported as not verified.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Callable

from . import config
from .codes import InvalidCode, normalize_code
from .envelope import basis, envelope, missing, now_iso
from .market_service import MarketError

RISK_TTL = 6 * 3600.0
RISK_FALLBACK = 24 * 3600.0
MAX_CODES = 50
VERIFIED_SCOPE = "仅名称前缀（ST/*ST/退）与沪深退市名单；风险原因、监管措施、重大违法均未核验，不代表“无风险”"
_NOT_VERIFIED = "未核验"

SH = "SH"
SZ = "SZ"
BJ = "BJ"
_EXCHANGE_NAME = {SH: "上交所", SZ: "深交所", BJ: "北交所"}


def st_status(name: str) -> str:
    """'正常' / 'ST' / '*ST' / '退市整理期' from a listing name (whitespace and full-width spaces ignored)."""
    squeezed = re.sub(r"\s+", "", name)
    if re.match(r"^S?\*ST", squeezed):
        return "*ST"
    if re.match(r"^S?ST", squeezed):
        return "ST"
    if squeezed.endswith("退"):
        return "退市整理期"
    return "正常"


def _text(value: Any) -> str:
    return "" if value is None else re.sub(r"\s+", "", str(value))


def _date(value: Any) -> str | None:
    match = re.match(r"(\d{4})-(\d{2})-(\d{2})", str(value or ""))
    return match[0] if match else None


def _current_list(fetch, **kwargs):
    # The gateway owns list expiry. AKShare's process-wide LRU has no time limit.
    if callable(getattr(fetch, "cache_info", None)) and hasattr(fetch, "__wrapped__"):
        fetch = fetch.__wrapped__
    return fetch(**kwargs)


class RiskSources:
    """Reads the exchange lists through the shared host governor; each method returns plain records."""

    def __init__(self, governor: Any) -> None:
        self.governor = governor

    def _call(self, host: str, fn: Callable[[], Any]) -> list[dict[str, Any]]:
        frame = self.governor.run_external(host, fn, timeout=config.AKSHARE_TIMEOUT)
        if frame is None or getattr(frame, "empty", False):
            return []
        return list(frame.to_dict(orient="records"))

    def sh_names(self) -> list[dict[str, Any]]:
        import akshare as ak

        host = "query.sse.com.cn"
        main = self._call(host, lambda: _current_list(ak.stock_info_sh_name_code, symbol="主板A股"))
        star = self._call(host, lambda: _current_list(ak.stock_info_sh_name_code, symbol="科创板"))
        return [{"code": r.get("证券代码"), "name": r.get("证券简称"), "listed": r.get("上市日期")} for r in main + star]

    def sz_names(self) -> list[dict[str, Any]]:
        import akshare as ak

        rows = self._call("www.szse.cn", lambda: _current_list(ak.stock_info_sz_name_code, symbol="A股列表"))
        return [{"code": r.get("A股代码"), "name": r.get("A股简称"), "listed": r.get("A股上市日期")} for r in rows]

    def bj_names(self) -> list[dict[str, Any]]:
        import akshare as ak

        rows = self._call("www.bse.cn", lambda: _current_list(ak.stock_info_bj_name_code))
        return [{"code": r.get("证券代码"), "name": r.get("证券简称"), "listed": r.get("上市日期")} for r in rows]

    def sh_delist(self) -> list[dict[str, Any]]:
        import akshare as ak

        rows = self._call("query.sse.com.cn", lambda: ak.stock_info_sh_delist())
        return [{"code": r.get("公司代码"), "name": r.get("公司简称"), "listed": r.get("上市日期"),
                 "date": r.get("暂停上市日期"), "kind": "暂停上市日期"} for r in rows]

    def sz_delist(self) -> list[dict[str, Any]]:
        import akshare as ak

        rows = self._call("www.szse.cn", lambda: ak.stock_info_sz_delist())
        return [{"code": r.get("证券代码"), "name": r.get("证券简称"), "listed": r.get("上市日期"),
                 "date": r.get("终止上市日期"), "kind": "终止上市日期"} for r in rows]


def build_snapshot(sources: Any, now: datetime) -> dict[str, Any]:
    """Fetch every list; a list that cannot be read marks its exchange as unavailable instead of failing the lot."""
    names: dict[str, dict[str, Any]] = {}
    delisted: dict[str, dict[str, Any]] = {}
    failed: dict[str, str] = {}
    plan = {
        SH: [("names", sources.sh_names), ("delist", sources.sh_delist)],
        SZ: [("names", sources.sz_names), ("delist", sources.sz_delist)],
        BJ: [("names", sources.bj_names)],
    }
    for exchange, steps in plan.items():
        collected: list[tuple[str, list[dict[str, Any]]]] = []
        try:
            for kind, fn in steps:
                rows = _retry(fn)
                if not rows:
                    raise RuntimeError(f"empty {kind}")
                collected.append((kind, rows))
        except Exception as exc:  # noqa: BLE001 - one exchange failing must not hide the others
            failed[exchange] = type(exc).__name__
            continue
        for kind, rows in collected:
            for row in rows:
                code = _text(row.get("code")).zfill(6)
                if not re.fullmatch(r"\d{6}", code):
                    continue
                if kind == "names":
                    names[code] = {"name": _text(row.get("name")), "listed": _date(row.get("listed")), "exchange": exchange}
                else:
                    delisted[code] = {"name": _text(row.get("name")), "date": _date(row.get("date")),
                                      "kind": row.get("kind"), "exchange": exchange}
    return {"fetched_at": now_iso(now), "names": names, "delisted": delisted, "failed": failed}


def _retry(fn: Callable[[], list[dict[str, Any]]]) -> list[dict[str, Any]]:
    try:
        return fn()
    except Exception:  # noqa: BLE001 - one retry for transient resets, then the caller records the failure
        return fn()


class RiskTools:
    def __init__(self, service: Any, sources: Any = None) -> None:
        self.service = service
        self.sources = sources or RiskSources(service.governor)

    def company_risk(self, args: dict[str, Any]) -> dict[str, Any]:
        raw = args.get("codes")
        if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_CODES:
            raise MarketError(f"codes 必须是 1 到 {MAX_CODES} 个代码的数组，例如 [\"600519\", \"000001\"]")
        codes = []
        for value in raw:
            try:
                code = normalize_code(value)
            except InvalidCode as exc:
                raise MarketError(str(exc)) from None
            if code.is_index:
                raise MarketError(f"{value} 是指数代码，company_risk 只接受股票代码")
            if code.canonical not in [c.canonical for c in codes]:
                codes.append(code)
        snapshot = self.service._cached(  # noqa: SLF001
            "company_risk|lists", RISK_TTL, RISK_FALLBACK, lambda: build_snapshot(self.sources, self.service.now()),
            ttl_for=lambda result: 60.0 if result["failed"] else RISK_TTL,
        )
        if len(snapshot["failed"]) == 3:
            raise MarketError("沪深北的名单暂时都取不到，无法判断；请稍后再试，不要把这当作“无风险”")
        names, delisted, failed = snapshot["names"], snapshot["delisted"], snapshot["failed"]
        items: list[dict[str, Any]] = []
        gaps: list[dict[str, Any]] = []
        for code in codes:
            digits = code.digits
            item: dict[str, Any] = {"code": code.canonical, "exchange": code.exchange}
            if code.exchange in failed:
                item.update(data_status="unavailable", name=None, st_status=None, delist_list_hit=None)
                gaps.append(missing("st_status", f"{_EXCHANGE_NAME[code.exchange]}名单暂时取不到", item=code.canonical))
            else:
                listed = names.get(digits)
                hit = delisted.get(digits)
                if listed is None and hit is None:
                    item.update(data_status="not_found", name=None, st_status=None, delist_list_hit=False)
                    gaps.append(missing("st_status", "不在当前沪深北 A 股名单也不在退市名单（可能是基金、债券或新代码）", item=code.canonical))
                else:
                    name = (listed or {}).get("name") or hit["name"]
                    item.update(
                        data_status="ok",
                        name=name,
                        listed_on=(listed or hit).get("listed"),
                        st_status=st_status(name) if listed else "已退市",
                        delist_list_hit=hit is not None,
                    )
                    if hit is not None:
                        item.update(delist_list=_EXCHANGE_NAME[hit["exchange"]], delist_date=hit["date"],
                                    delist_date_kind=hit["kind"])
                    if code.exchange == BJ:
                        item["delist_list_hit"] = None
                        gaps.append(missing("delist_list_hit", "北交所没有可用的退市名单，未核验", item=code.canonical))
            item.update(risk_reason=_NOT_VERIFIED, regulatory_actions=_NOT_VERIFIED)
            items.append(item)
        status = "partial" if gaps else "ok"
        notes = [
            basis("st_status", "按交易所当前名称前缀判断：ST、*ST 即被实施风险警示，名称以“退”结尾为退市整理期；其余为“正常”，只表示名称无标记"),
            basis("delist_list_hit", "命中上交所或深交所退市公司名单；上交所给暂停上市日期，深交所给终止上市日期；北交所无名单"),
            basis("risk_reason", _NOT_VERIFIED + "：风险原因、监管措施和重大违法未核验，不得当作“无风险”"),
        ]
        return envelope(
            status,
            data={"count": len(items), "items": items, "verified_scope": VERIFIED_SCOPE,
                  "lists_fetched_at": snapshot["fetched_at"]},
            as_of=snapshot["fetched_at"],
            stale=bool(snapshot.get("stale")),
            basis_items=notes,
            missing_items=gaps[:20],
        )
