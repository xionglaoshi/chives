"""Market-data adapters for the replay engine.

``DailyStoreSource`` reads the T154 database read-only and reuses its price-limit
rules (``limit_ratio`` plus ``limit_price_from``) for the section 0 limit-up
test.  ``InMemorySource`` is the hand-written-bar adapter used by unit and
property tests, so the state machine itself never touches SQLite.
"""

from __future__ import annotations

import hashlib
import json
from datetime import date, datetime, time
from pathlib import Path
from typing import Iterable, Protocol

from cn_daily_store import DailyStore
from cn_daily_store.db import SHANGHAI, names_on
from cn_daily_store.delisting import consolidation_on
from cn_daily_store.limits import (
    is_delisting_name,
    is_st_name,
    limit_price_from,
    limit_ratio_for,
    round_half_up_to_cent,
)
from cn_daily_store.name_history import research_names_on
from cn_daily_store.session_status import status_on

from .state import BarView


class MarketSource(Protocol):
    def calendar(self) -> list[date]: ...

    def universe(self, day: date) -> set[str]: ...

    def qfq_bars(self, day: date) -> dict[str, BarView]: ...

    def raw_closes(self, day: date) -> dict[str, float]: ...

    def is_limit_up(self, code: str, day: date, raw_close: float, prev_raw_close: float | None) -> bool: ...

    def warmup_limits(self, day: date, as_of: datetime) -> tuple[dict[str, bool], str | None]: ...


def warmup_cutoff(day: date) -> datetime:
    return min(datetime.now(SHANGHAI), datetime.combine(day, time.max, tzinfo=SHANGHAI))


def verified_warmup_limits(store: DailyStore, day: date, as_of: datetime) -> tuple[dict[str, bool], str | None]:
    """Classify prior sessions for a new decision using its frozen data cutoff.

    Missing or disputed inputs are absent from the result. A supplier's
    ordinary price-band hit can veto a new first board, even when no historical
    abbreviation is available. It cannot qualify a security for a new order.
    """
    as_of = store.research_as_of or as_of
    session = day.isoformat()
    names = names_on(store.conn, session, as_of=as_of)
    names_digest = None
    if store.research_as_of is not None:
        historical, names_digest = research_names_on(store.conn, session, as_of=as_of)
        names = historical | names
    members = store.listed_on(day, as_of=as_of)
    consolidations = consolidation_on(store.conn, session, as_of=as_of)
    archive = status_on(store.conn, session, as_of=as_of)
    archived = archive.rows if archive else {}
    local = {row["code"]: row for row in store.conn.execute(
        """SELECT code,close,volume,open,high,low,adj_factor FROM bars WHERE date=?""", (session,),
    )}
    limits: dict[str, bool] = {}
    for code in names.keys() | archived.keys():
        listing = members.get(code)
        if listing is None:
            continue
        name = names.get(code)
        if is_delisting_name(name) or code in consolidations:
            continue
        row, status = local.get(code), archived.get(code)
        if status:
            close, volume = (row["close"], row["volume"]) if row is not None else (None, None)
            if not status.agrees_with_bar(close, volume) or name and is_st_name(name) != status.st:
                continue
            if not status.trading:
                limits[code] = False
                continue
        if row is None or not (row["volume"] > 0 and row["adj_factor"] > 0 and row["low"] > 0
                               and row["low"] <= row["open"] <= row["high"]
                               and row["low"] <= row["close"] <= row["high"]):
            continue
        if store.trading_days_since(listing.listed_on, day) <= 5:
            limits[code] = False
            continue
        if status:
            reference, st = status.reference_close, status.st
        elif name:
            previous = store.previous_bar(code, day)
            if previous is None or previous.close <= 0:
                continue
            reference, st = previous.close, is_st_name(name)
        else:
            continue
        ratio = limit_ratio_for(listing.board, day, st)
        if ratio is not None:
            limits[code] = round_half_up_to_cent(row["close"]) == limit_price_from(reference, ratio)
    digest = archive.sha256 if archive else None
    if consolidations or names_digest:
        inputs = [digest, consolidations] if names_digest is None else [digest, consolidations, names_digest]
        evidence = json.dumps(inputs, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(evidence).hexdigest()
    return limits, digest


class DailyStoreSource:
    """Adapter over ``cn_daily_store.DailyStore`` (read-only).

    ST identity requires a name supported by evidence for that session.
    Missing history disqualifies new entries and leaves the limit price unknown.
    """

    def __init__(self, db_path: Path | str | None = None, *, research_as_of: datetime | None = None) -> None:
        self.store = DailyStore(db_path, research_as_of=research_as_of)
        self._calendar = self.store.calendar()

    def close(self) -> None:
        self.store.close()

    def calendar(self) -> list[date]:
        return self._calendar

    def universe(self, day: date) -> set[str]:
        return set(self.store.universe(day))

    def qfq_bars(self, day: date) -> dict[str, BarView]:
        return {
            code: BarView(close=bar.close, low=bar.low, high=bar.high, volume=bar.volume)
            for code, bar in self.store.bars_on(day, adjust="qfq").items() if bar.volume > 0
        }

    def raw_closes(self, day: date) -> dict[str, float]:
        return {code: bar.close for code, bar in self.store.bars_on(day, adjust="none").items() if bar.volume > 0}

    def warmup_limits(self, day: date, as_of: datetime) -> tuple[dict[str, bool], str | None]:
        return verified_warmup_limits(self.store, day, as_of)

    def is_limit_up(self, code: str, day: date, raw_close: float, prev_raw_close: float | None) -> bool:
        ratio = self.store.limit_ratio(code, day)
        if ratio is None or prev_raw_close is None:
            return False
        expected = limit_price_from(prev_raw_close, ratio)
        return round_half_up_to_cent(raw_close) == expected


class InMemorySource:
    """Deterministic synthetic source for tests (no adjustment factors)."""

    def __init__(
        self,
        calendar: list[date],
        bars: dict[str, dict[date, BarView]],
        universe_by_day: dict[date, set[str]],
        limit_up_days: Iterable[tuple[str, date]] = (),
    ) -> None:
        self._calendar = sorted(calendar)
        self._bars = bars
        self._universe = universe_by_day
        self._limit = set(limit_up_days)

    def calendar(self) -> list[date]:
        return self._calendar

    def universe(self, day: date) -> set[str]:
        return set(self._universe.get(day, set()))

    def qfq_bars(self, day: date) -> dict[str, BarView]:
        return {code: series[day] for code, series in self._bars.items() if day in series}

    def raw_closes(self, day: date) -> dict[str, float]:
        return {code: series[day].close for code, series in self._bars.items() if day in series}

    def is_limit_up(self, code: str, day: date, raw_close: float, prev_raw_close: float | None) -> bool:
        return (code, day) in self._limit

    def warmup_limits(self, day: date, as_of: datetime) -> tuple[dict[str, bool], str | None]:
        return {code: (code, day) in self._limit for code in self._bars}, None
