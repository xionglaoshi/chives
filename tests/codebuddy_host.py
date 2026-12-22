"""POSIX integration. Local model fixture, real Tencent CLI and running market gateway."""
from pathlib import Path
import site
import json,sys,os,tempfile,subprocess,threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_POST(self):
  d=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
  restricted=self.server.restricted
  if restricted:
   assert not d.get("tools")
  else:
   assert {t["function"]["name"] for t in d["tools"]}=={"WaitForMcpServers","ToolSearch","DeferExecuteTool"}
  count=sum(m['role']=='tool' for m in d['messages'])
  if count==2:assert "Found 1 tool" in d["messages"][-1]["content"]
  if count==3: assert [b["close"] for b in json.loads(d["messages"][-1]["content"])["data"]["bars"]]==[1556.02,1549.02,1568.88]
  name,args=[("WaitForMcpServers",{}),("ToolSearch",{"tool_names":["mcp__chives__market_bars","Bash","Write"]}),("mcp__chives__market_bars",dict(code="600519.SH",interval="1d",adjust="none",start="2025-04-01",end="2025-04-03",limit=3))][count%3]
  delta=dict(role="assistant",tool_calls=[dict(index=0,id="call_"+str(count),type="function",function=dict(name=name,arguments=json.dumps(args)))])
  if restricted:delta=dict(role="assistant",content="no tools")
  elif count>=3:delta=dict(role="assistant",content="verified three bars")
  self.send_response(200);self.send_header("Content-Type","text/event-stream");self.end_headers()
  for val,stop in [(delta,None),({},"stop" if restricted or count>=3 else "tool_calls")]:
   self.wfile.write(("data: "+json.dumps(dict(id="id",model="test-model",object="chat.completion.chunk",created=12345,choices=[dict(index=0,delta=val,finish_reason=stop)]))+"\n\n").encode())
  self.wfile.write(b"data: [DONE]\n\n")
with tempfile.TemporaryDirectory() as temp:
 server=ThreadingHTTPServer(("127.0.0.1",0),Handler)
 server.restricted=False
 threading.Thread(target=server.serve_forever,daemon=True).start()
 env=dict(PATH=os.environ["PATH"],HOME=temp,LANG='en_US.UTF-8',PYTHONUSERBASE=site.getuserbase(),CODEBUDDY_BASE_URL=f"http://127.0.0.1:{server.server_port}",CODEBUDDY_API_KEY="local-placeholder",CODEBUDDY_MODEL="test-model",HTTPS_PROXY="http://127.0.0.1:1",HTTP_PROXY="http://127.0.0.1:1",NO_PROXY="localhost,127.0.0.1")
 root=Path(__file__).resolve().parents[1]
 binary=Path(sys.argv[1])
 port=int(sys.argv[2])
 assert binary.is_absolute() and binary.name=="codebuddy" and binary.is_file() and 1024<port<65536
 env.update(CHIVESMCP_AGENT="codebuddy",CALENDAR_PYTHON=sys.executable,PATH=str(binary.parent)+os.pathsep+env["PATH"])
 test="""
 import {HostDriver} from './apps/server/dist/harness/host.js';
 import assert from 'node:assert/strict';
 const host=new HostDriver(process.cwd(),process.env.HOME,'http://127.0.0.1:'+process.argv[1]);
 try{
   assert.equal(host.info().selected,'codebuddy');
   assert.equal(host.ready,true);
   const restricted=process.argv[2]==='restricted';
   const context={market:!restricted,bot:'advisor',persona:'',tools:[],env:{},connections:[]};
   const result=await host.run('read 3 daily bars','advisor',{},undefined,context);
   assert.equal(result,restricted?'no tools':'verified three bars');
   console.log(result);
 }finally{await host.shutdown();}
 """
 for mode in ["market","restricted"]:
  server.restricted=mode=="restricted"
  subprocess.run(["node","--input-type=module","-e",test,str(port),mode],env=env,cwd=root,timeout=45,check=True)
 server.shutdown()
 server.server_close()
