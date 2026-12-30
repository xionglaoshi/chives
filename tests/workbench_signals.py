"""Check the host Agent uses the application studio and preserves its workbench preview."""
import io
import json
import os
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib import request

client = run_path(str(Path(__file__).resolve().parents[1] / 'packages/chives-data/src/chives_data/workbench_tools.py'))
preview = dict(schema=1, research={'watch': '观察价格未跟上的公司'}, plans={'match': 'all'},
               sell={'match': 'any'}, evidence=['当前值', '会话引用'])
with TemporaryDirectory() as tmp, patch.dict(os.environ, CHIVES_MCP_STUDIO_LOCAL='1'):
    root = Path(tmp) / 'runtime'
    root.mkdir()
    (root / 'instance.json').write_text(json.dumps(dict(port=8888, instance='test')))
    tool = next(t for t in client['tools'](None) if t['name'] == 'chives_bot_studio')
    assert all(k in tool['description'] for k in ('workbench','duties','persona','publishedGuide','profile.introduction'))
    for action in ('read', 'select', 'accept', 'confirm'):
        with patch.object(request, 'build_opener') as build:
            result = dict(id='example', workbench=preview, duties='职责', persona='人格', publishedGuide='详解', profile={'introduction':'简介'}, authorization={'receipt': 'verified'}, trialResult='large')
            build.return_value.open.side_effect = [
                io.BytesIO(b'{"instance":"test","product":"Chives"}'),
                io.BytesIO(json.dumps(result).encode())]
            args = dict(action=action, id='example', revision=4)
            reply = client['call'](Path(tmp), None, 'chives_bot_studio', args)
            sent = build.return_value.open.call_args.args[0]
            assert sent.full_url == 'http://127.0.0.1:8888/api/settings/desk/bot-workshop'
            assert json.loads(sent.data) == dict(args, background=True)
            assert reply['workbench'] == preview and reply['authorization'] == result['authorization']
            assert all(reply[k]==result[k] for k in ('duties','persona','publishedGuide','profile'))
            assert 'trialResult' not in reply
print('Host studio routing and workbench preview passed')
