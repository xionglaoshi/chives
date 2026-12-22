"""Research-only filters on the original buys. Keep all existing exits and sizing."""
import numpy as np
import pandas as pd


def filters(prices, eligible):
    close, average = prices["close"], prices["ma60"]
    valid = eligible & np.isfinite(average) & np.isfinite(close)
    above = close > average
    observations = valid.sum(axis=1)
    breadth = (observations > 0) & (2 * (above & valid).sum(axis=1) >= observations)
    returns = pd.DataFrame(close).pct_change(fill_method=None)
    return {
        "calm": returns.rolling(20).std().to_numpy() <= 0.03,
        "stable": returns.abs().to_numpy() <= 0.04,
        "cool": close <= prices["ma20"] * 1.08,
        "persist": pd.DataFrame(above).rolling(5).sum().to_numpy() == 5,
        "breadth": np.broadcast_to(breadth[:, None], close.shape),
    }


def candidate(history, strategy, mask):
    if mask.dtype != np.bool_ or mask.shape != history[7].shape:
        raise ValueError("候选过滤条件与股票池不匹配")
    signals = {
        (key, i): [row for row in rows if mask[i, row[1]]]
        for (key, i), rows in history[6].items() if key == strategy
    }
    return (*history[:6], signals, *history[7:])


def first_ma_cross(prices, sessions=20):
    """Allow a strict MA20 cross if no previous cross occurred in the last sessions."""
    if sessions < 1:
        raise ValueError("回看期必须大于零")
    close, mean = prices["close"], prices["ma20"]
    # Signal-day eligibility and volume remain enforced by the original strategy.
    delta = pd.DataFrame(close - mean)
    previous = delta.ffill().shift()
    crosses = (delta > 0) & (previous < 0)
    recently = crosses.shift(fill_value=False).rolling(sessions, min_periods=sessions).sum()
    return (crosses & recently.eq(0)).to_numpy()


def followup_filters(prices):
    """Additional close filters for the manager's next isolated experiment."""
    average = pd.DataFrame(prices["ma20"])
    weekly = pd.DataFrame(prices["close"]).pct_change(5, fill_method=None)
    return {
        "ma20up": (average > average.shift(5)).to_numpy(),
        "weekly": ((weekly > 0) & (weekly <= 0.08)).to_numpy(),
    }
