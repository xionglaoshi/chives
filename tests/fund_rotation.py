"""Pure dated fixtures for the sector rotation strategy. No external market service or account."""
import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts'))
from fund_rotation import INDUSTRIES, exclusions, pulse


class RotationChecks(unittest.TestCase):
    def test_disqualifications(self):
        # Every column except the first and the last has exactly one exclusion.
        shape = 240, 6
        price = np.full(shape, 10.)
        high, low, cost, turnover = price.copy(), price.copy(), price.copy(), np.full(shape, 5.)
        lows, ret = np.zeros(shape), np.zeros(shape)
        lows[-1, 1], ret[-1, 1] = 4, -.01
        high[60, 2] = 30.01
        cost[:, 3] = 10.1
        turnover[:, 4] = .1
        # A low on the very same day does not prove a subsequent high.
        high[-1, 5], low[-1, 5] = 30., 9.
        result = exclusions(239, np.arange(6), price, high, low, cost, turnover, lows, ret, 0)
        self.assertEqual(result.tolist(), [True, False, False, False, False, True])

    def test_relative_trigger_frozen_at_signal_close(self):
        # One laggard with a fresh three-day advance and unusually high share of turnover.
        dates = list(pd.bdate_range('2023-01-03', periods=269).strftime('%Y-%m-%d'))
        a = {code: {d: [100., 1.] for d in dates} for code in INDUSTRIES}
        m = dict.fromkeys(dates, 100.)
        code = next(iter(a))
        key = INDUSTRIES[code][0]
        for d in dates[210:250]:
            a[code][d] = [80., 1.]
        a[code][dates[250]] = [89., 5.]
        before = pulse(dates[:251], a, m)[dates[250]]
        self.assertIn('弱转强', before['sectors'][key]['alert'])
        for d in dates[251:]:
            a[code][d] = [10., 200.]
            m[d] = 10.
        after = pulse(dates, a, m)[dates[250]]
        self.assertEqual(before, after)
        del a[code][dates[250]]
        incomplete = pulse(dates, a, m)[dates[250]]
        self.assertFalse(incomplete['complete'])
        self.assertFalse(any(row['alert'] for row in incomplete['sectors'].values()))

    def test_no_index_substitution(self):
        days = ['2024-01-02', '2024-01-03']
        sectors = {code: {d: [10., 5.] for d in days} for code in INDUSTRIES}
        with self.assertRaisesRegex(ValueError, '基准'):
            pulse(days, sectors, {days[0]: 1, days[1]: 0})


if __name__ == '__main__':
    unittest.main()
