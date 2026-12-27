import unittest
from types import SimpleNamespace
from fund_session_risk import resolve, exclusions


class SessionRisk(unittest.TestCase):
    def test_reviewed_names_are_bound_to_notice_and_session(self):
        import hashlib
        from pathlib import Path
        from fund_session_risk import reviewed_names
        parent = 'a' * 64
        day, code = '2026-12-23', '603360.SH'
        raw = (Path(__file__).resolve().parents[1] / "config/session-risk-notices.json").read_bytes()
        binding = f"{parent}|{day}|{hashlib.sha256(raw).hexdigest()}"
        snap = dict(day=day, parentSha256=parent, states={code: "2"},
                    sha256=hashlib.sha256(binding.encode()).hexdigest())
        names = {code: '百傲化学', '600000.SH': '百傲化学'}
        result = reviewed_names(snap, day, names)
        self.assertEqual(result, {code: 'ST百傲', '600000.SH': '百傲化学'})
        self.assertEqual(names[code], '百傲化学')
        self.assertEqual(reviewed_names(snap, day, {code: '其他名称'})[code], '其他名称')
        self.assertEqual(reviewed_names({}, day, names), names)
        blocked = {**snap, 'states': {code: '0'}}
        self.assertEqual(reviewed_names(blocked, day, names), names)
        self.assertIn(code, resolve(0, {}, [(code, 10, 10, 1)], names, None, blocked['states'])[1])
        for bad in [dict(states={code: '1'}), dict(day='2026-12-22'), dict(sha256=parent)]:
            with self.assertRaises(ValueError):
                reviewed_names({**snap, **bad}, day, names)

    def test_verified_public_slice_and_local_conflict(self):
        from fund_session_risk import session_risk
        day = "2026-12-24"
        codes = ["60000%d.SH" % i for i in range(5)]
        rows = [(c, 10, 11, 100) for c in codes]
        data = dict(day=day, sha256="a"*64, states=dict(zip(codes, "1210")))
        known, conflicts, halted = resolve(0, {}, rows, {codes[2]: "ST样本", codes[3]: "样本"}, None,
                                           session_risk(data, day))
        self.assertFalse(known[codes[0]])
        self.assertTrue(known[codes[1]])
        self.assertEqual(set(exclusions(rows, known, conflicts, halted)), set(codes[2:]))
        for bad in [dict(day="2026-12-23"), dict(states={codes[0]: "12"}), dict(sha256="")]:
            with self.assertRaises(ValueError):
                session_risk({**data, **bad}, day)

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
