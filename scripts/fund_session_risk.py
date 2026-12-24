"""Resolve exact-session ST evidence for isolated historical scans only."""
from cn_daily_store.limits import is_st_name


def resolve(day_index, panel, rows, names, archive):
    known = {c: is_st_name(n) for c, n in names.items() if n}
    conflicts, halted = set(), set()
    for code, opening, close, volume in rows:
        status = archive.rows.get(code) if archive else None
        if status is not None:
            if (not status.agrees_with_bar(close, volume)
                    or known.setdefault(code, status.st) != status.st):
                conflicts.add(code)
            if not status.trading:
                halted.add(code)
        if code not in panel:
            continue
        indices, flags, opens, closes = panel[code]
        i = indices[day_index]
        if i < 0 or flags[i] == 0:
            continue
        if (flags[i] == 4 or opening is None or close is None
                or not abs(opening - float(opens[i])) < .001
                or not abs(close - float(closes[i])) < .001):
            conflicts.add(code)
        elif known.setdefault(code, bool(flags[i] == 2)) != (flags[i] == 2):
            conflicts.add(code)
    return known, conflicts, halted


def exclusions(rows, known, conflicts, halted):
    blocked = {}
    for code, _, close, volume in rows:
        if close is None:
            blocked[code] = "日线无效"
        elif code in conflicts:
            blocked[code] = "状态与行情冲突"
        elif code not in known:
            blocked[code] = "名称及风险状态缺失"
        elif code in halted or not volume:
            blocked[code] = "停牌或无成交"
    return blocked
