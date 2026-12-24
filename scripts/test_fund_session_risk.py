import unittest
from types import SimpleNamespace
from fund_session_risk import resolve, exclusions


class SessionRisk(unittest.TestCase):
    def test_exact_session_only(self):
        rows = [('A', 10, 11, 100)]
        panel = {'A': ([0, -1, 1], [1, 2], [10, 10], [11, 11])}
        self.assertEqual(resolve(0, panel, rows, {}, None)[0], {'A': False})
        self.assertEqual(resolve(2, panel, rows, {}, None)[0], {'A': True})
        self.assertIn('A', exclusions(rows, *resolve(1, panel, rows, {}, None)))
        self.assertIn('A', resolve(2, panel, rows, {'A': '普通股'}, None)[1])
        self.assertIn('A', resolve(0, panel, [('A', 9, 11, 100)], {}, None)[1])

    def test_status_without_name(self):
        rows = [('A', 10, 11, 100), ('B', None, None, None)]
        record = SimpleNamespace(st=True, trading=True, agrees_with_bar=lambda p,v: p == 11)
        archive = SimpleNamespace(rows={'A': record})
        result = resolve(0, {}, rows, {}, archive)
        self.assertEqual(result[0], {'A': True})
        self.assertEqual(exclusions(rows, *result), {'B': '日线无效'})


if __name__ == '__main__':
    unittest.main()
