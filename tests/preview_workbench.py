"""Exercise Vite development and preview against a disposable Chives instance."""
import os
from pathlib import Path
import subprocess
import tempfile
import threading

from platform_instance import Server
from share_profiles import ROOT, profile, request

PROBE = """
import {createServer,preview} from 'vite';
import assert from 'node:assert/strict';
const expected=process.env.EXPECTED_INSTANCE;
for(const kind of ['dev','preview']){
 const app=kind==='dev'?await createServer({server:{port:0}}):await preview({preview:{port:0}});
 try{
  if(kind==='dev')await app.listen();
  const {address,port}=app.httpServer.address();
  assert.equal(address,'127.0.0.1');
  const origin='http://127.0.0.1:'+port;
  const html=await fetch(origin+'/');
  assert.equal(html.status,200);
  assert.match(await html.text(),/<div id="root"/);
  const url=origin+'/api/health';
  const res=await fetch(url,{headers:{origin}});
  assert.equal(res.status,200);
  const health=await res.json();
  assert.equal(health.product,'Chives');
  assert.equal(health.instance,expected);
  assert.equal((await fetch(url,{headers:{origin:'https://example.invalid'}})).status,403);
  console.log(kind,port,'workbench, instance identity and cross-origin rejection OK');
 }finally{await app.close();}
}
"""


def main():
    with tempfile.TemporaryDirectory() as folder, Server(0, Path(folder)/'hub.db') as hub:
        thread=threading.Thread(target=hub.serve_forever,daemon=True)
        thread.start()
        try:
            base=Path(folder).resolve()/'profile'
            endpoint=f'http://127.0.0.1:{hub.server_port}'
            with profile(base,endpoint) as url:
                expected=request(url+'/api/health')['instance']
                env=dict(os.environ, CHIVES_PORT=url.rsplit(':',1)[1], EXPECTED_INSTANCE=expected,
                         CHIVES_SHARED_FRONTEND='1')
                subprocess.run(['node','--input-type=module','-e',PROBE],check=True,
                               cwd=ROOT/'apps/web',env=env,timeout=50)
        finally:
            hub.shutdown()
            thread.join()


if __name__=='__main__':
    main()
