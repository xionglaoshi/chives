"""Maintain the customer's 32 style cards under the archive writer lock."""
import json
from datetime import datetime

from user_archive import ROOT, dump, publish

CARD_PATH = "attributes/style-cards.json"
CATALOG = json.loads((ROOT / "presets/style-assessment/cards.json").read_text(encoding="utf-8"))
UNITS = {"integer": "", "months": " 个月", "percent": "%", "days_median": " 个交易日",
         "days_monthly": " 个交易日/月"}


def field_note(field, value, pending):
    label = field["label"]
    if value is None:
        return label + " · 待核实"
    kind = field["domain"]["kind"]
    if isinstance(value, list):
        display = "、".join(value) or "无"
    elif isinstance(value, bool):
        display = "是" if value else "否"
    elif isinstance(value, (int, float)):
        if field["id"] == "A13":
            display = "C" + str(value)
        elif kind == "integer":
            display = f"{value} / {field['domain']['arguments'][-1]}"
        else:
            display = str(value) + UNITS.get(kind, "")
    else:
        display = value
    return label + " · " + display + ("（保留原值，待复核）" if pending else "")


def save_style_cards(user, db, fields, *, seed=None, job=None, refresh_history=False):
    path = user / CARD_PATH
    if path.exists():
        cards = json.loads(path.read_text(encoding="utf-8"))
    else:
        cards = seed or {"version": 1, "previousUpdated": None, "featured": [], "clarify": [],
                         "items": [dict(id=c["id"], title=c["title"], reading="", position=None) for c in CATALOG]}
    items = {c["id"]: c for c in cards["items"]}
    if cards["version"] != 1 or len(cards["items"]) != len(CATALOG) or set(items) != {c["id"] for c in CATALOG}:
        raise ValueError("倾向卡编号不完整，原文件已保留")

    if refresh_history and seed and seed["previousUpdated"] and (
            not cards["previousUpdated"] or seed["previousUpdated"] >= cards["previousUpdated"]):
        for incoming in seed["items"]:
            card = items[incoming["id"]]
            card.update(reading=incoming["reading"], position=incoming["position"])
        for key in ("previousUpdated", "featured", "clarify"):
            cards[key] = seed[key]
        cards["items"] = [items[c["id"]] for c in seed["items"]]

    # Use the last accepted value, retaining any later open question alongside it.
    values, pending, notes = {}, {}, {}
    for key, value, decision, origin in db.execute(
        "SELECT d.attribute,d.new_value,d.decision,b.origin FROM decisions d JOIN batches b USING(source_id) ORDER BY d.seq"
    ):
        if key not in fields:
            continue
        if decision == "applied":
            values[key] = json.loads(value) if origin != "provisional" else None
        pending[key] = decision != "applied"
    for key in pending:
        notes[fields[key]["id"]] = field_note(fields[key], values.get(key), pending[key])
    for definition in CATALOG:
        items[definition["id"]]["notes"] = [notes[i] for i in definition["interviewFields"] if i in notes]

    if job:
        evidence = job["evidence"]
        fresh = set(job.get("supplementRefs", []))
        for update in job["review"].get("styleCards", []):
            refs = set(update["refs"])
            if not refs or not refs.issubset(evidence) or (fresh and not refs.intersection(fresh)):
                continue
            rank = 2
            if job["kind"] == "daily":
                messages = {evidence[r].get("message", r) for r in refs if evidence[r].get("role") == "user"}
                trades = {r for r in refs if evidence[r].get("role") == "trade"}
                if update.get("verifiedBehavior") and trades and len(trades) + len(messages) >= 2:
                    rank = 0
                elif messages:
                    rank = 1
                else:
                    continue
            card = items[update["id"]]
            prior = card.get("review")
            if prior and (rank > prior["rank"] or (rank == prior["rank"] and
                    datetime.fromisoformat(job["at"]) < datetime.fromisoformat(prior["at"]))):
                continue
            card["review"] = dict(text=update["text"], refs=update["refs"], at=job["at"], rank=rank,
                                  source="sources/" + job["id"] + ".json")
    publish(path, dump(cards))
