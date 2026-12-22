import {mkdtempSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect,vi} from 'vitest';
import {HttpConnector} from '../src/harness/http-connector.js';
import {HostDriver} from '../src/harness/host.js';
import {closeServer,listen} from './support.js';

const mock=vi.hoisted(()=>({connect:vi.fn()}));
vi.mock('../src/settings/mcp-client.js',()=>mock);

it('reuses a healthy worker only under its current grant and closes it on rotation, expiry and shutdown',async()=>{
 const home=mkdtempSync(join(tmpdir(),'connector-'));
 const host=new HostDriver(home,home,'http://127.0.0.1:19099');
 host.select('workbuddy');
 const connector=new HttpConnector(home,host);
 const workers:{transport:object|undefined;close:ReturnType<typeof vi.fn>}[]=[];
 mock.connect.mockImplementation(async()=>{
   const worker={transport:{} as object|undefined,close:vi.fn(async()=>{}),listTools:async()=>({tools:[]})};
   workers.push(worker);
   return worker;
 });
 const server=createServer((req,res)=>{
   void connector.handle(req,res,async()=>({jsonrpc:'2.0',id:1,method:'tools/list',params:{}}))
     .catch(()=>{res.writeHead(500);res.end();});
 });
 try{
   const url=await listen(server);
   const list=async(token:string)=>{
     const response=await fetch(url+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,
       'content-type':'application/json',accept:'application/json, text/event-stream'},body:'{}'});
     const text=await response.text();
     if(response.ok)expect(JSON.parse(text).result.tools).toEqual([]);
     return response.status;
   };
   const first=connector.issue();
   expect(await list(first)).toBe(200);
   expect(await list(first)).toBe(200);
   expect(workers).toHaveLength(1);
   const original=mock.connect.mock.calls[0]![0].env.CHIVES_MCP_HTTP_GRANT;
   expect(connector.acceptsTaskGrant(original)).toBe(true);
   const second=connector.issue();
   expect(connector.acceptsTaskGrant(original)).toBe(false);
   expect(workers[0]!.close).toHaveBeenCalledTimes(1);
   expect(await list(first)).toBe(401);
   expect(await list(second)).toBe(200);
   workers[1]!.transport=undefined;
   expect(await list(second)).toBe(200);
   expect(workers).toHaveLength(3);
   connector.revoke();
   expect(workers[2]!.close).toHaveBeenCalledTimes(1);
   expect(await list(second)).toBe(401);
   const third=connector.issue(true);
   vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
   expect(await list(third)).toBe(200);
   expect(connector.acceptsTaskGrant(mock.connect.mock.calls[3]![0].env.CHIVES_MCP_HTTP_GRANT)).toBe(false);
   await vi.advanceTimersByTimeAsync(30001);
   expect(workers[3]!.close).toHaveBeenCalledTimes(1);
   vi.useRealTimers();
   expect(await list(third)).toBe(200);
   await connector.close();
   expect(workers[4]!.close).toHaveBeenCalledTimes(1);
   expect(await list(third)).toBe(401);
 }finally{
   vi.useRealTimers();
   await connector.close();
   await closeServer(server);
   await host.shutdown();
   rmSync(home,{recursive:true,force:true});
 }
});
