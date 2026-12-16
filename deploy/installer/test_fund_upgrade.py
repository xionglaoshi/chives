"""Verify the supervisor can retry a stopped or interrupted fund migration."""
import tempfile
import unittest
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

import install


class FundUpgradeTests(unittest.TestCase):
    def test_failed_activation_can_retry_from_the_same_legacy_release(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            ready = root / "ready"
            old = root / "releases/v1"
            new = root / "releases/v2"
            (old / "bots").mkdir(parents=True)
            runner = new / "scripts/cutover-fund-bots.mjs"
            runner.parent.mkdir(parents=True)
            runner.touch()
            account = root / "user-data/funds/wave_fund/account.json"
            account.parent.mkdir(parents=True)
            account.touch()
            ready.write_text(old.name)
            cutover = root / "runtime/fund-cutover-test"

            def run(command, **_):
                return CompletedProcess(command, 0, stdout=f"{cutover}\n")

            with (
                patch.object(install, "stop_service", side_effect=lambda _: ready.unlink(missing_ok=True)),
                patch.object(install, "runtime", return_value=("node", "python", {})),
                patch.object(install, "start", side_effect=[RuntimeError("startup interrupted"), None]),
                patch.object(install.subprocess, "run", side_effect=run) as calls,
            ):
                install.control(root, old, "stop")
                self.assertFalse(ready.exists())
                with self.assertRaisesRegex(RuntimeError, "startup interrupted"):
                    install.control(root, new, "restart")
                self.assertEqual(install.prior_service_release(root), old.name)
                install.control(root, new, "restart")

            self.assertEqual(install.prior_service_release(root), new.name)
            commands = [call.args[0] for call in calls.call_args_list]
            self.assertEqual([command[2] for command in commands], ["prepare", "apply", "revert", "prepare", "apply"])
            self.assertEqual(commands[0][4], str(old))
            self.assertEqual(commands[0], commands[3])
