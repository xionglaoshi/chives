"""Isolated Hub authorization/compatibility test. No live service or user files."""
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from secrets import token_hex
import unittest

from hub.server import Invalid, Market


class CardAccess(unittest.TestCase):
    def test_public_summary(self):
        with TemporaryDirectory() as folder:
            hub = Market(Path(folder) / "hub.db")
            a, b = ("u_" + token_hex(16) for _ in range(2))
            first, second = ("Bearer " + token_hex(32) for _ in range(2))
            for uid, auth in [(a, first), (b, second)]:
                hub.write("/v1/devices", auth, dict(uid=uid, recoveryHash=token_hex(32)))
            target = dict(bot="idea_case_fund", version=token_hex(32))
            # Supply just the version key looked up by check_topic_target.
            with closing(hub.open()) as c, c:
                c.execute("INSERT INTO packages VALUES(?,?,?,?)", (a, target["bot"], target["version"], "{}"))
            query = dict(author=a, **target)
            self.assertEqual(hub.read("/v1/ideas", query), {"card": None})
            # 2024–25 four-stock historical study. Legacy card has no snapshot.
            card = dict(start="2024-01-01", end="2025-12-31", window=5, mode="estimate", digest=token_hex(32),
                        all=dict(count=69, valid=69, up=32, average=-0.06274045630451074),
                        included=dict(count=33, valid=33, up=11, average=-0.3942546855973075),
                        excluded=dict(count=36, valid=36, up=21, average=0.2411475872138863))

            def send(auth=first, owner=a, **changes):
                return hub.write("/v1/ideas", auth, dict(uid=owner, card={**card, **changes}, **target))

            def reject(status, *args, **changes):
                with self.assertRaises(Invalid) as error:
                    send(*args, **changes)
                self.assertEqual(error.exception.status, status)

            reject(403, second)
            reject(404, second, b)
            for field in ("source", "url", "email", "chat", "token", "filename"):
                reject(400, **{field: "PRIVATE_MARKER"})
            reject(400, included={**card["included"], "quote": "PRIVATE_MARKER"})
            self.assertEqual(hub.read("/v1/ideas", query), {"card": None})
            self.assertEqual(send(), {"recorded": card["digest"]})
            self.assertEqual(send(), {"recorded": card["digest"]})
            reject(409, digest=token_hex(32))
            self.assertEqual(hub.read("/v1/ideas", query), {"card": card})
            with closing(hub.open()) as c:
                self.assertEqual(c.execute("SELECT count(*) FROM idea_cards").fetchone()[0], 1)
                self.assertNotIn("PRIVATE_MARKER", "".join(c.iterdump()))


if __name__ == "__main__":
    unittest.main()
