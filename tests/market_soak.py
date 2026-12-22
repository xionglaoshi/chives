"""Exercise real uploaders against a disposable HTTP hub, never a deployment."""
import argparse
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import closing

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from hub.server import Server, check


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--hours", type=int, choices=range(1, 13))
    options = parser.parse_args()
    rounds = (options.hours * 60 + 1) if options.hours else 4
    pace = 60 if options.hours else 0
    with tempfile.TemporaryDirectory(prefix="市场耐久 ") as tmp, Server(0, Path(tmp)/"hub.sqlite") as hub:
        seen = set()
        counts = {"before": 0, "after": 0, "duplicate": 0}
        write = hub.market.write
        lock = threading.Lock()

        def interrupt(route, auth, data):
            if route != "/v1/events":
                return write(route, auth, data)
            uid, seq = data["uid"], data["seq"]
            stage = None
            if seq % 10 in (2, 3):
                with lock:
                    if (uid, seq) not in seen:
                        seen.add((uid, seq))
                        stage = "before" if seq % 10 == 2 else "after"
                        counts[stage] += 1
            if stage == "before":
                check(False, "busy", 503)
            result = write(route, auth, data)
            if stage == "after":
                check(False, "unavailable", 503)
            if result.get("duplicate"):
                with lock:
                    counts["duplicate"] += 1
            return result

        hub.market.write = interrupt
        thread = threading.Thread(target=hub.serve_forever, daemon=True)
        thread.start()
        started = time.monotonic()
        try:
            with (ROOT/"tests/market-soak.mjs").open("rb") as script:
                subprocess.run(["node", "--import", "tsx", "--input-type=module", "-",
                    tmp, str(hub.server_port), str(rounds), str(pace)], stdin=script,
                    cwd=ROOT/"apps/server", timeout=rounds*(pace+20)+120, check=True)
            with closing(sqlite3.connect(Path(tmp)/"hub.sqlite")) as db:
                assert db.execute("PRAGMA quick_check").fetchall() == [("ok",)]
                assert db.execute("SELECT count(*) FROM events").fetchone()[0] == rounds*100
                assert db.execute("SELECT count(*) FROM bots WHERE seq=?", (rounds,)).fetchone()[0] == 100
            assert counts["before"] == counts["after"] == counts["duplicate"] == 100*((rounds+7)//10)
            print(json.dumps(dict(counts, seconds=round(time.monotonic()-started, 2), events=rounds*100,
                databaseBytes=(Path(tmp)/"hub.sqlite").stat().st_size)))
        finally:
            hub.shutdown()
            thread.join()


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    main()
