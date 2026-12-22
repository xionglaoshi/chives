"""Exercise first-install CLI selection without modifying login services or user skills."""
import json
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import install


def check(home,agent,cli=False):
    with patch.multiple(install,HOME=home,RUNTIME=home/"runtime",
                        prepare=lambda:None,link_skills=lambda targets:None,
                        service=lambda action:None),patch.object(sys,"argv",["install.py","--agent",agent]+(["--trae-cli"] if cli else [])):
        output=StringIO()
        with redirect_stdout(output):
            install.main()
        assert output.getvalue().endswith(install.host_config(agent,None,cli)+"\n"),agent
        assert "--assist" not in output.getvalue()


if __name__=="__main__":
    if not __debug__:
        raise SystemExit("Run without -O")
    with tempfile.TemporaryDirectory() as folder:
        base=Path(folder).resolve()
        for agent in install.AGENTS:
            home=base/agent
            check(home,agent)
            path=home/"user-data/agent.json"
            assert json.loads(path.read_bytes())==dict(agent=agent)
            check(home,"codex" if agent!="codex" else "mcp")
            assert json.loads(path.read_bytes())==dict(agent=agent)
            path.unlink()
            (path.parent/"chives.sqlite").touch()
            check(home,agent)
            assert not path.exists()
        check(base/"trae-cli","trae",True)
        (base/"racing").mkdir()
        (base/"windows").mkdir()
        def race(src,dst):
            dst.write_bytes(b'{"agent":"claude"}')
            raise FileExistsError
        # Windows rename refuses an existing destination, unlike POSIX rename.
        with patch.object(install,"sys",wraps=sys) as platform,patch.object(install.os,"link",side_effect=AssertionError):
            platform.platform="win32"
            with patch.object(install.os,"rename",side_effect=race):
                assert install.initial_agent(base/"racing","codex") is False
            assert json.loads((base/"racing/user-data/agent.json").read_bytes())=={"agent":"claude"}
            assert install.initial_agent(base/"windows","hermes")
            assert json.loads((base/"windows/user-data/agent.json").read_bytes())=={"agent":"hermes"}
        print(len(install.AGENTS),"first-install choices verified, saved and automatic preferences preserved")
