"""Run with the host Hermes Python, passing the running ChivesMCP Python path."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

if __name__ == "__main__":
    if not __debug__ or len(sys.argv) != 2 or not Path(sys.argv[1]).is_absolute():
        raise SystemExit("Usage: hermes-python tests/hermes_native.py /absolute/path/to/chives-python")
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root))
    from install import QUERY_TOOLS
    sys.path.pop(0)
    child = os.environ.copy()
    child.pop("PYTHONPATH", None)
    config = subprocess.check_output(
        [sys.argv[1], str(root / "install.py"), "config", "--agent", "hermes", "--hermes-assets"],
        env=child,
    )
    with tempfile.TemporaryDirectory(prefix="Hermes QA ") as folder:
        os.environ["HERMES_HOME"] = folder
        os.environ.pop("PYTHONPATH", None)
        (Path(folder) / "config.yaml").write_bytes(config)
        try:
            from tools.mcp.manager import discover_mcp_tools, shutdown_all_managers
            from tools.registry import registry
        except ImportError:
            print("Hermes import failed", file=sys.stderr)
            raise SystemExit(41)
        try:
            names = discover_mcp_tools()
            quote = "mcp__chives__market_bars"
            expected = {"mcp__chives__" + name for name in QUERY_TOOLS}
            expected.add("mcp__chivesassets__chives_task_tool")
            if len(names) != len(expected) or set(names) != expected:
                raise SystemExit(42)
            response = registry.dispatch(quote, dict(
                code="600519.SH", interval="1d", adjust="none",
                start="2025-04-01", end="2025-04-03", limit=3,
            ))
            outer = json.loads(response) if isinstance(response, str) else response
            if "input_responses" in str(outer.get("error", "")):
                print("Check Hermes MCP SDK version against its pyproject.toml", file=sys.stderr)
                raise SystemExit(43)
            if "result" not in outer:
                raise SystemExit(44)
            data = json.loads(outer["result"])
            if data.get("status") != "ok":
                raise SystemExit(45)
            bars = data["data"]["bars"]
            assert [bar["time"][:10] for bar in bars] == ["2025-04-01", "2025-04-02", "2025-04-03"]
            closes = [bar["close"] for bar in bars]
            assert closes == [1556.02, 1549.02, 1568.88]
            print("Hermes 29+1", quote, closes)
        finally:
            shutdown_all_managers()
