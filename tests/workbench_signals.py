"""Host creation must not call the desktop service or lose the review preview."""
import json
import os
from pathlib import Path
from runpy import run_path
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib import request

repo = Path(__file__).resolve().parents[1]
client = run_path(str(repo / 'packages/chives-data/src/chives_data/workbench_tools.py'))
preview = dict(schema=1, research={'watch': '观察价格未跟上的公司'}, plans={'match': 'all'},
               sell={'match': 'any'}, evidence=['当前值', '会话引用'])
with TemporaryDirectory() as tmp, patch.dict(os.environ, CHIVES_MCP_STUDIO_LOCAL='1'):
    tool = next(t for t in client['tools'](None) if t['name'] == 'chives_bot_studio')
    assert all(k in tool['description'] for k in ('宿主独立创建','workbench','duties','persona','publishedGuide','profile.introduction'))
    assert 'rotationDraft' in tool['inputSchema']['properties']['action']['enum']
    assert 'attachments' in tool['inputSchema']['properties']
    assert not any(t['name']=='chives_bot_studio' for t in client['tools']('codex'))
    with patch.object(request,'build_opener',side_effect=AssertionError('HTTP studio forbidden')), patch.object(subprocess,'run') as run:
        for action in ('read','select','accept','confirm'):
            result = dict(id='example',channel='host',workbench=preview, duties='职责', persona='人格',
                          publishedGuide='详解', profile={'introduction':'简介'},
                          authorization={'receipt':'verified'}, trialResult='large')
            run.return_value = subprocess.CompletedProcess([],0,json.dumps(result).encode())
            args = dict(action=action,id='example',revision=4,receipt='private-receipt')
            reply = client['call'](Path(tmp),None,'chives_bot_studio',args)
            command = run.call_args.args[0]
            assert command[-2:]==[str(repo/'scripts/chives_studio.py'),'-']
            assert 'private-receipt' not in ' '.join(command)
            assert json.loads(run.call_args.kwargs['input'])==args
            assert run.call_args.kwargs['env']['CHIVESMCP_HOME']==str(Path(tmp).resolve())
            assert reply['workbench']==preview and reply['authorization']==result['authorization']
            assert all(reply[k]==result[k] for k in ('channel','duties','persona','publishedGuide','profile'))
            assert 'trialResult' not in reply and 'studioUrl' not in reply
        for agent, enabled in [('codex','1'),(None,'0')]:
            os.environ['CHIVES_MCP_STUDIO_LOCAL']=enabled
            try:
                client['call'](Path(tmp),agent,'chives_bot_studio',{'action':'start'})
                raise AssertionError('tool must be private to the local host')
            except ValueError:
                pass
        assert run.call_count==4
    assert not (Path(tmp)/'runtime/instance.json').exists()
print('Independent host studio routing, access and workbench preview passed')
