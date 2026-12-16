import unittest
from fund_lab import catalogue, proposal_rows, restrict, improves, intersect_ranked


class Research(unittest.TestCase):
    def test_catalogue_and_iteration(self):
        specs = catalogue()
        self.assertEqual(len(specs), 20)
        self.assertEqual(sum(len(v["frontier"]) for v in specs.values()), 56)
        for k, s in specs.items():
            self.assertFalse(s["active"])
            first = list(proposal_rows(k, s, 1, None))
            self.assertIn(s["parameters"], first)
            second = list(proposal_rows(k, s, 2, s["parameters"]))
            self.assertTrue(any(row not in first for row in second))

    def test_only_tighten(self):
        x = [None] * 6 + [{("ma", 1): [(-1.5, 0, 0, 0), (-2, 1, 0, 0)]}]
        self.assertEqual(restrict(x, "ma", 1.8)[6]["ma", 1], [(-2, 1, 0, 0)])
        with self.assertRaises(ValueError):
            restrict(x, "ma", 1.4)
        ranked = [None] * 6 + [{("ma", 1): [(-3, 0, 0, 0), (1, 1, 0, 0)]}]
        filtered = intersect_ranked(ranked, restrict(x, "ma", 1.8))
        self.assertEqual(filtered[6]["ma", 1], [(1, 1, 0, 0)])
        self.assertEqual(len(x[6]["ma", 1]), 2)

    def test_no_exits_not_zero(self):
        self.assertFalse(
            improves(dict(annual=0.3, accuracy=1), dict(annual=0.2, accuracy=None))
        )
