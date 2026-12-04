"""Local workbench adapter for the same locked ledger used by the portfolio tools."""
import json
import sys
from datetime import date
from portfolio_mcp.fields import MAX_POSITIONS, validate_positions
from portfolio_mcp.envelope import envelope
from pathlib import Path
from portfolio_mcp.symbols import normalize_symbol
from portfolio_mcp.errors import PortfolioError
from portfolio_mcp.service import PortfolioService
from portfolio_mcp.store import PortfolioStore


class EditStore(PortfolioStore):
    def __init__(self, expected):
        super().__init__()
        self.expected = expected

    def apply(self, change):
        def checked(state):
            if state.warnings:
                raise PortfolioError("portfolio_corrupt", "持仓文件异常，请先恢复备份。")
            if self.expected is not None and self.expected not in state.positions:
                raise PortfolioError("stale", "这条持仓已经变化，请刷新后再编辑。")
            return change(state)
        return super().apply(checked)


def run(body):
    action = body.get("action")
    row = body.get("row", {})
    expected = body.get("original")
    store = EditStore(expected)
    service = PortfolioService(store, quotes=None, kline=None)
    if action in ("preview_additions", "confirm_additions"):
        try:
            rows = validate_positions(body.get("rows"))
            if not rows:
                raise PortfolioError("empty_batch", "请提供要添加的证券、股数和成本价。")
            directory = Path(__file__).resolve().parents[4] / "apps/web/public/holdings-securities.json"
            names = json.loads(directory.read_text(encoding="utf-8"))
            for item in rows:
                if names.get(item["code"]) != item["name"]:
                    raise PortfolioError("invalid_security", "请核对证券简称与代码：" + item["code"])
            def split(state):
                if state.warnings:
                    raise PortfolioError("portfolio_corrupt", "请先恢复持仓文件。")
                present = {p["code"] for p in state.positions}
                added = [p for p in rows if p["code"] not in present]
                if len(present) + len(added) > MAX_POSITIONS:
                    raise PortfolioError("too_many_positions", f"最多支持 {MAX_POSITIONS} 只持仓。")
                return added, [p["code"] for p in rows if p["code"] in present]
            if action == "preview_additions":
                added, skipped = split(store.snapshot())
                return envelope(data={"mode": "live", "added": added, "skipped": skipped}, private=True)
            def insert(state):
                added, _ = split(state)
                if added:
                    state.positions.extend(added)
                    state.as_of = date.today().isoformat()
                return state
            result = store.apply(insert)
            added, skipped = split(result.before)
            return envelope(data={"mode": "live", "added": len(added), "skipped": skipped}, warnings=result.warnings, private=True)
        except PortfolioError as exc:
            return envelope(status="error", error_code=exc.code, error_message=exc.message, private=True)
    if action == "behavior":
        from collections import Counter
        snapshot = store.snapshot()
        counts = Counter((t["date"], t["code"], t["side"]) for t in snapshot.trades
                         if body["start"] <= t["date"] <= body["end"]
                         and (not body.get("code") or t["code"][:6] == body["code"][:6]))
        rows = [{"day": day, "symbol": symbol, "side": side, "fills": n, "mode": "live"}
                for (day, symbol, side), n in sorted(counts.items(), reverse=True)]
        return envelope(status="ready", data={"days": rows, "source": "客户持仓账本已确认成交"}, warnings=snapshot.warnings, private=True)
    if action == "get":
        return service.get()
    if action in ("quote", "add"):
        directory = Path(__file__).resolve().parents[4] / "apps/web/public/holdings-securities.json"
        names = json.loads(directory.read_text(encoding="utf-8"))
    if action == "quote":
        from portfolio_mcp.workbench_price import read_price
        return {"ok": True, "warnings": [], "data": read_price(body.get("code"), names)}
    if action == "add":
        try:
            code = normalize_symbol(row.get("code")).canonical
        except PortfolioError:
            code = None
        if code not in names or names[code] != row.get("name"):
            return {"ok": False, "error": {"code": "invalid_security", "message": "证券代码或简称有误，请从本地证券名录中选择。"}}
        result = service.add_position(dict(row, merge=False))
    elif action in ("edit", "remove") and isinstance(expected, dict) and expected.get("code"):
        args = {"code": expected["code"]}
        if action == "edit":
            result = service.update_position(dict(args, fields=row))
        else:
            result = service.remove_position(args)
    else:
        raise ValueError("未知持仓操作")
    return service.get() if result["ok"] else result


if __name__ == "__main__":
    print(json.dumps(run(json.load(sys.stdin)), ensure_ascii=False))
