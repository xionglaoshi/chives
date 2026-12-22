"""Real DSH, Claude Code or OpenCode CLI against a loopback model. No user profile or model credentials."""
import json, os, site, subprocess, sys, tempfile, threading
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT=Path(__file__).resolve().parents[1]
JS="""
import {HostDriver} from './apps/server/dist/harness/host.js';
import assert from 'node:assert/strict';
const d=new HostDriver(process.cwd(),process.env.HOME,'http://127.0.0.1:1');
try{
 const tools=process.argv[1]==='empty'?[]:['read_skill'];
 const resources={shared:true,tools,skills:['company-profile']};
 const context={bot:'advisor',market:false,persona:'',tools,connections:[],
    env:{CHIVES_EFFECTIVE_RESOURCES:JSON.stringify(resources)}};
 assert.equal(d.info().selected,process.env.CHIVESMCP_AGENT);
 assert.equal(await d.run('skill_probe_261','advisor',{},undefined,context),'verified');
}finally{await d.shutdown();}
"""

class Model(BaseHTTPRequestHandler):
    def log_message(self,*a):pass

    def do_POST(self):
        data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        tools=[t.get('function',t).get('name','') for t in data.get('tools',[])]
        read=next((t for t in tools if t.endswith('read_skill')),None)
        mode=self.server.mode
        body=json.dumps(data['messages'],ensure_ascii=False)
        doc=(ROOT/'skills/company-profile/SKILL.md').read_text(encoding='utf8').strip()
        marker={'allowed':doc,'excluded':'技能不存在或此 Bot 未获分配','empty':''}[mode]
        results=[block for message in data['messages'] if isinstance(message.get('content'),list)
                 for block in message['content'] if block.get('type')=='tool_result' and block.get('tool_use_id')=='toolu_261']
        results.extend(m for m in data['messages'] if m.get('role')=='tool' and m.get('tool_call_id')=='toolu_261')
        done=bool(results)
        def text(value):
            if isinstance(value,str):
                return value
            if isinstance(value,list):
                return ''.join(map(text,value))
            if isinstance(value,dict):
                return text(value.get('text',value.get('content','')))
            return ''
        payload=text(results)
        if payload.startswith('{'):
            try:
                decoded=json.loads(payload)
            except ValueError:
                decoded=None
            if isinstance(decoded,dict) and isinstance(decoded.get('result'),str):
                payload=decoded['result']
        scoped=[t for t in tools if t.startswith(('mcp__assets__','mcp__chives__','assets_','chives_'))]
        ok=('skill_probe_261' in body and scoped==([read] if read and mode!='empty' else [])
            and '持仓服务会同步客户授权的持仓' not in body and (not done or (payload.strip()==marker if mode=='allowed' else marker in payload)))
        self.server.events.append((mode,read,done,ok))
        print(mode,len(tools),read,done,ok,len(payload),flush=True)
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream')
        self.end_headers()
        if self.server.agent=='opencode':
            if read and not done and mode!='empty':
                skill='company-profile' if mode=='allowed' else 'technical-signals'
                fn=dict(name=read,arguments=json.dumps(dict(name=skill)))
                delta=dict(role='assistant',tool_calls=[dict(index=0,id='toolu_261',type='function',function=fn)])
                stop='tool_calls'
            else:
                delta=dict(role='assistant',content='verified' if ok else 'failed')
                stop='stop'
            for chunk,reason in [(delta,None),({},stop)]:
                msg=dict(id='chatcmpl-261',object='chat.completion.chunk',created=12345,model='probe',
                         choices=[dict(index=0,delta=chunk,finish_reason=reason)])
                self.wfile.write(('data: '+json.dumps(msg)+'\n\n').encode())
            self.wfile.write(b'data: [DONE]\n\n')
            return
        def send(t,**kw):
            self.wfile.write(('event: '+t+'\ndata: '+json.dumps(dict(type=t,**kw))+'\n\n').encode())
        send('message_start',message=dict(id='msg_261',type='message',role='assistant',model=data['model'],
            content=[],stop_reason=None,stop_sequence=None,usage=dict(input_tokens=8,output_tokens=1)))
        if read and not done and mode!='empty':
            skill='company-profile' if mode=='allowed' else 'technical-signals'
            send('content_block_start',index=0,content_block=dict(type='tool_use',id='toolu_261',name=read,input={}))
            send('content_block_delta',index=0,delta=dict(type='input_json_delta',partial_json=json.dumps(dict(name=skill))))
            stop='tool_use'
        else:
            send('content_block_start',index=0,content_block=dict(type='text',text=''))
            send('content_block_delta',index=0,delta=dict(type='text_delta',text='verified' if ok else 'failed'))
            stop='end_turn'
        send('content_block_stop',index=0)
        send('message_delta',delta=dict(stop_reason=stop,stop_sequence=None),usage=dict(output_tokens=9))
        send('message_stop')

def main(binary):
    assert binary.is_absolute() and binary.is_file() and binary.stem in ('claude','opencode','dsh')
    with tempfile.TemporaryDirectory(prefix='测试 DSH ') as tmp, ThreadingHTTPServer(('127.0.0.1',0),Model) as srv:
        home=Path(tmp).resolve()
        (home/'bots/advisor/profile').mkdir(parents=True)
        env={k:v for k,v in os.environ.items() if k.upper() in {'PATH','SYSTEMROOT','COMSPEC','PATHEXT','WINDIR'}}
        env.update(HOME=str(home),USERPROFILE=str(home),PATH=str(binary.parent)+os.pathsep+env['PATH'],
            TMPDIR=tmp,TEMP=tmp,TMP=tmp,CHIVESMCP_AGENT=binary.stem,PYTHONUSERBASE=site.getuserbase(),
            CALENDAR_PYTHON=sys.executable,DEEPSEEK_API_KEY='localtest',NO_PROXY='localhost,127.0.0.1',
            HTTP_PROXY='http://127.0.0.1:1',HTTPS_PROXY='http://127.0.0.1:1',
            DEEPSEEK_BASE_URL=f'http://127.0.0.1:{srv.server_port}')
        srv.agent=binary.stem
        if srv.agent=='claude':
            env.update(ANTHROPIC_BASE_URL=env['DEEPSEEK_BASE_URL'],ANTHROPIC_API_KEY='localtest',
                       CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1')
        if srv.agent=='opencode':
            provider=dict(npm='@ai-sdk/openai-compatible',name='Local',models=dict(probe=dict(name='probe')),
                          options=dict(baseURL=env['DEEPSEEK_BASE_URL']+'/v1',apiKey='localtest'))
            env.update(OPENCODE_CONFIG_CONTENT=json.dumps(dict(model='localtest/probe',
                       enabled_providers=['localtest'],provider={'localtest':provider})),
                       OPENCODE_DISABLE_AUTOUPDATE='1',OPENCODE_DISABLE_MODELS_FETCH='1')
        worker=threading.Thread(target=srv.serve_forever,daemon=True)
        worker.start()
        try:
            for mode in ('allowed','excluded','empty'):
                srv.mode=mode
                srv.events=[]
                subprocess.run(['node','--input-type=module','-e',JS,mode],cwd=ROOT,env=env,timeout=60,check=True)
                assert srv.events and all(v[3] for v in srv.events)
                assert [v[2] for v in srv.events if v[1]]==([] if mode=='empty' else [False,True])
                for ext in ('*.json','*.yml'):
                    assert not list((home/'host-runs/advisor').glob(ext))
        finally:
            srv.shutdown()
            worker.join()

if __name__=='__main__':
    if not __debug__:raise SystemExit('run without -O')
    main(Path(sys.argv[1]))
