"""Resolve exact-session ST evidence for isolated historical scans only."""
from cn_daily_store.limits import is_st_name


def session_risk(snapshot, day):
    import re
    states = snapshot.get("states")
    if (snapshot.get("day") != day or not re.fullmatch(r"[0-9a-f]{64}", snapshot.get("sha256", ""))
            or not isinstance(states, dict) or not states
            or any(not re.fullmatch(r"[0-9]{6}\.(SH|SZ)", code) or flag not in ("0", "1", "2")
                   for code, flag in states.items())):
        raise ValueError("公共风险状态与选股日不一致")
    return states


def resolve(day_index, panel, rows, names, archive, public=None):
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
        if public is not None and code.endswith((".SH", ".SZ")):
            flag = public.get(code)
            if flag not in ("1", "2") or known.setdefault(code, flag == "2") != (flag == "2"):
                conflicts.add(code)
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


def reviewed_names(snapshot, day, names):
    """Apply only the stale abbreviation identified by the bound pre-session notice."""
    import hashlib
    import json
    import re
    from pathlib import Path

    if "parentSha256" not in snapshot:
        return names
    parent = snapshot["parentSha256"]
    raw = (Path(__file__).resolve().parents[1] / "config/session-risk-notices.json").read_bytes()
    binding = f"{parent}|{day}|{hashlib.sha256(raw).hexdigest()}"
    if (not isinstance(parent, str) or not re.fullmatch("[a-f0-9]{64}", parent)
            or hashlib.sha256(binding.encode()).hexdigest() != snapshot.get("sha256")
            or day != snapshot.get("day")):
        raise ValueError("风险公告摘要不一致")
    updated = names.copy()
    matched = False
    for row in json.loads(raw):
        code = row["code"]
        if row["day"] != day or snapshot["states"].get(code) not in ("0", "2"):
            continue
        if (row["source"].split("/")[-2] >= day or row["was"] != "0" or row["state"] != "2"
                or not is_st_name(row["effective_name"])):
            raise ValueError("风险公告生效日或状态无效")
        matched = True
        if snapshot["states"][code] == "2" and names.get(code) == row["previous_name"]:
            updated[code] = row["effective_name"]
    if not matched:
        raise ValueError("缺少当日风险公告")
    return updated
