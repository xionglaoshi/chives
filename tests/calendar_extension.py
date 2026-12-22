"""Cross-year updates must leave installed files and the active ledger alone."""
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import json
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from scripts.session_calendar import extend, prepare_calendar, read_days


class Extension(unittest.TestCase):
    def test_corrupt_startup(self):
        with TemporaryDirectory() as tmp:
            seed = Path(tmp)/"seed.json"
            cache = Path(tmp)/"days.json"
            seed.write_text('["2026-12-31"]')
            for raw in (b'["2026-', b'[{}]', b'["2026-02-30"]', b'\xff'):
                cache.write_bytes(raw)
                before = set(cache.parent.glob("*.bak"))
                self.assertTrue(prepare_calendar(seed, cache))
                backup, = set(cache.parent.glob("*.bak")) - before
                self.assertEqual(backup.read_bytes(), raw)
                self.assertEqual(read_days(cache), read_days(seed))
                self.assertFalse(prepare_calendar(seed, cache))
            cache.write_text('["2026-12-31","2027-01-04"]')
            self.assertFalse(prepare_calendar(seed, cache))
            self.assertEqual(read_days(cache)[-1], "2027-01-04")
            seed.write_bytes(b'[')
            cache.write_bytes(b'invalid')
            with self.assertRaises(ValueError):
                prepare_calendar(seed, cache)
            self.assertEqual(cache.read_bytes(), b'invalid')
            with self.assertRaises(ValueError):
                prepare_calendar(cache, cache)

    def test_preserve(self):
        with TemporaryDirectory() as tmp:
            seed=Path(tmp)/"seed.json"
            cache=Path(tmp)/"用户 #1"/"days.json"
            initial=["2025-12-30","2025-12-31"]
            more=initial+["2026-01-05","2026-01-06"]
            seed.write_text(json.dumps(initial))
            self.assertTrue(extend(seed,cache))
            self.assertTrue(extend(seed,cache,more))
            self.assertFalse(extend(seed,cache))
            self.assertEqual(read_days(seed),initial)
            for bad in (initial,more[1:],more+["incorrect"],more+more):
                with self.assertRaises(ValueError):
                    extend(seed,cache,bad)
                self.assertEqual(read_days(cache),more)
            with self.assertRaises(ValueError):
                extend(seed,seed,more)
            seed.write_text(json.dumps(more+["2026-01-07"]))
            self.assertTrue(extend(seed,cache))
            self.assertEqual(read_days(cache),read_days(seed))


if __name__=="__main__":
    unittest.main()
