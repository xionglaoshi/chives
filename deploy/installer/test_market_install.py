"""Validate the two distribution lists without importing Linux-only server modules."""
import ast
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import install

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def market_paths(script, variable):
    tree = ast.parse((HERE / script).read_text(encoding="utf8"))
    value = next(n.value for n in tree.body if isinstance(n, ast.Assign)
                 and getattr(n.targets[0], "id", None) == variable)
    return sorted(p for p in ast.literal_eval(value) if p.split("/")[0] == "market")


class MarketInstallTests(unittest.TestCase):
    def test_clients_load_from_clean_package(self):
        paths = market_paths("server.py", "PATHS")
        self.assertEqual(paths, market_paths("build_release.py", "SOURCE"))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "market").mkdir()
            for path in paths:
                self.assertTrue(path.endswith(".mjs"))
                shutil.copyfile(ROOT / path, root / path)
            env = {k: v for k, v in os.environ.items() if not k.startswith(("CHIVES_", "NODE_"))}
            subprocess.run(["node", "--input-type=module", "-e",
                            "import {bootstrap} from './market/bootstrap.mjs';"
                            "import {syncFunds} from './market/upload.mjs';"
                            "await bootstrap(process.cwd(),{},process.cwd());"
                            "if(typeof syncFunds!=='function')process.exit(1)"],
                           check=True, cwd=root, env=env)
            self.assertEqual(list(root.iterdir()), [root / "market"])

    def test_packaged_sync_survives_process_restart_and_respects_ownership(self):
        # Only files available to an installed client, no repository imports or network.
        script = """
import {syncFunds} from './market/upload.mjs'
const [phase, ownerId] = process.argv.slice(2)
const calls = []
const funds = new Map()
for (const [id,extra] of [['mine_fund',{}],['copy_fund',{market:{workId:'copy'}}],
 ['child_fund',{parent:{id:'other'}}],['foreign_fund',{ownerId:'someone'}]]) {
 const pkg={format:2,id,release:'1.0.0',strategy:{nativeParameters:{threshold:2}}}
 funds.set(id,{identity:{id,ownerId,...extra},revisions:{active:()=>pkg}})
}
await syncFunds(funds,{ownerId,privateSync:true,ledgerBots:[]},process.cwd(),
 new Date('2026-12-20T20:01:00+08:00'),async item=>{
  calls.push(item)
  if(phase==='offline')throw Error('offline')
  return {accepted:true,requestId:item.requestId,digest:item.digest,head:'a'.repeat(64)}
 })
console.log(JSON.stringify(calls))
"""
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "market").mkdir()
            for path in market_paths("build_release.py", "SOURCE"):
                shutil.copyfile(ROOT / path, root / path)
            env = {k: v for k, v in os.environ.items() if not k.startswith(("CHIVES_", "NODE_"))}

            def run(phase, owner="trial"):
                result = subprocess.run(["node", "--input-type=module", "-", phase, owner],
                                        input=script, encoding="utf-8", capture_output=True,
                                        check=True, timeout=20, cwd=root, env=env)
                return json.loads(result.stdout)

            pending = run("offline")
            self.assertEqual([x["bot"] for x in pending], ["mine_fund"])
            self.assertEqual(pending[0]["kind"], "version")
            self.assertEqual(pending[0]["key"], "2026-12-20")
            self.assertEqual(run("online", "chives"), [])
            self.assertEqual(run("online"), pending)
            self.assertEqual(run("online"), [])
            self.assertEqual(list(root.glob("hub-*.state")), [root / "hub-trial-mine_fund.state"])

    def test_cancel_precedes_stop_and_migration(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            release = root / "releases" / "new"
            (release / "config").mkdir(parents=True)
            (release / "config/official-hub.json").write_text("{}")
            with patch.object(install, "runtime", return_value=("node", None, {})), \
                 patch.object(install.subprocess, "run", side_effect=subprocess.CalledProcessError(1, "node")) as run, \
                 patch.object(install, "stop_service") as stop, \
                 patch.object(install, "migrate_release_engine_state") as migrate:
                stream = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
                with patch("sys.stdout", stream), self.assertRaises(install.MarketLoginError):
                    install.control(root, release, "restart")
                self.assertIn(b"Chives", stream.buffer.getvalue())
                stop.assert_not_called()
                migrate.assert_not_called()
                self.assertEqual(run.call_args.args[0][1], str(release / "market/bootstrap.mjs"))
                install.control(root, release, "stop")
                stop.assert_called_once()
                run.assert_called_once()


if __name__ == "__main__":
    unittest.main()
