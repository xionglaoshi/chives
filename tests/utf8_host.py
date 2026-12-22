"""Exercise Chinese paths and JSON under a legacy pipe code page without changing the host."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root=Path(__file__).resolve().parents[1]
def cli(*args,payload=None):
    result=subprocess.run([sys.executable,'-B','-X','warn_default_encoding','-W','error::EncodingWarning:__main__',*args],
        cwd=root,env=env,input=json.dumps(payload,ensure_ascii=False).encode('utf-8'),capture_output=True,timeout=30)
    assert result.returncode==0,result.stderr.decode('utf8','replace')[-600:]
    return result.stdout.decode('utf-8')

for codec in ('cp936','cp1252','ascii'):
    with tempfile.TemporaryDirectory(prefix='韭菜 测试 ') as tmp:
        folder=Path(tmp).resolve()
        data=folder/'user-data'
        marker='测试路径 · 📈 € 收益率 3.5%'
        env=dict(os.environ,PYTHONUTF8='0',PYTHONIOENCODING=codec,CHIVESMCP_HOME=str(folder))
        cli('scripts/user_archive.py','--data',data,'init')
        name='wiki/投资复盘/每日复盘.md'
        doc=data/'user'/name
        doc.write_text('# '+marker,encoding='utf8')
        cli('scripts/user_archive.py','--data',data,'reindex')
        assert name in json.loads(cli('scripts/user_data_desk.py',data,'search',payload={'query':marker}))
        assert marker in str(json.loads(cli('scripts/user_data_desk.py',data,'preview',payload={'path':name})))
        config=folder/'配置.json'
        config.write_text(json.dumps({'mcpServers':{'研究':{'command':marker}}},ensure_ascii=False),encoding='utf8')
        output=cli('install.py','register','--mcp-json',config)
        assert '备份' in output and '韭菜 测试' in output
        servers=json.loads(config.read_bytes())['mcpServers']
        assert servers['研究']['command']==marker and 'chivesmcp' in servers
        print(codec,'init, reindex, search, preview and MCP merge OK')
