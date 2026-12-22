import {createHash,randomBytes,timingSafeEqual,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {finished} from 'node:stream/promises';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {connect} from '../settings/mcp-client.js';
import type {HostDriver} from './host.js';

type Worker=Awaited<ReturnType<typeof connect>>;

export class HttpConnector{
  private file:string;
  private active=new Set<AbortController>();
  private polls=new Set<AbortController>();
  // Keep at most one idle Python transport. Never share a busy worker with
  // another HTTP request: a long poll must not block quotes or a second user action.
  private idle:{worker:Worker;digest:string;timer:NodeJS.Timeout}|undefined;
  private closed=false;
  private async discard(){
    const cached=this.idle;
    this.idle=undefined;
    if(cached){
      clearTimeout(cached.timer);
      await cached.worker.close().catch(()=>{});
    }
  }
  private checkout(digest:string,spec:ReturnType<HostDriver['info']>['mcp']){
    const cached=this.idle;
    if(cached&&cached.digest===digest&&cached.worker.transport){
      this.idle=undefined;
      clearTimeout(cached.timer);
      return Promise.resolve(cached.worker);
    }
    void this.discard();
    return connect({...spec,env:{CHIVESMCP_HOME:this.home,PYTHONUTF8:'1',CHIVES_MCP_HTTP_GRANT:digest}});
  }
  private async release(worker:Worker,digest:string,signal:AbortSignal){
    if(signal.aborted||this.closed||this.idle||!worker.transport||this.grant()?.digest!==digest){
      await worker.close().catch(()=>{});
      return;
    }
    const timer=setTimeout(()=>{
      if(this.idle?.worker===worker)void this.discard();
    },30000);
    timer.unref();
    this.idle={worker,digest,timer};
  }
  async close(){
    this.closed=true;
    this.host.bridge.cancelHttp();
    for(const task of this.active)task.abort();
    await this.discard();
  }
  constructor(private home:string,private host:HostDriver){
    this.file=join(home,'runtime','http-connector.json');
  }
  private grant(){
    try{
      const grant=JSON.parse(readFileSync(this.file,'utf8'));
      if((grant.readOnly===undefined||typeof grant.readOnly==='boolean')&&grant.agent===this.host.selected&&grant.pull===this.host.info().pull&&
         typeof grant.digest==='string'&&/^[a-f0-9]{64}$/.test(grant.digest))return grant;
    }catch{/* disabled */}
  }
  acceptsTaskGrant(value:string){
    const grant=this.grant();
    return !this.closed&&!!grant&&grant.pull&&!grant.readOnly&&grant.digest===value;
  }
  get generation(){
    const value=this.grant()?.generation;
    return typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value)?value:null;
  }
  get enabled(){return Boolean(this.grant());}
  get readOnly(){
    const grant=this.grant();
    return !!grant&&(!grant.pull||grant.readOnly===true);
  }
  revoke(){
    if(existsSync(this.file))rmSync(this.file);
    this.host.bridge.cancelHttp();
    void this.discard();
    for(const task of this.active)task.abort();
  }
  issue(readOnly=false){
    const token=randomBytes(32).toString('hex');
    const digest=createHash('sha256').update(token).digest('hex');
    const tmp=this.file+'.'+randomUUID();
    mkdirSync(dirname(tmp),{recursive:true,mode:0o700});
    writeFileSync(tmp,JSON.stringify({agent:this.host.selected,pull:this.host.info().pull,readOnly,digest,generation:randomUUID()}),{flag:'wx',mode:0o600});
    renameSync(tmp,this.file);
    this.host.bridge.cancelHttp();
    void this.discard();
    for(const task of this.active)task.abort();
    return token;
  }
  async handle(req:IncomingMessage,res:ServerResponse,read:()=>Promise<Record<string,unknown>>){
    res.setHeader('Cache-Control','no-store');
    const grant=this.grant();
    const key=/^Bearer ([a-f0-9]{64})$/i.exec(req.headers.authorization??'')?.[1];
    if(this.closed||!grant||!key||!timingSafeEqual(createHash('sha256').update(key).digest(),Buffer.from(grant.digest,'hex'))){
      res.writeHead(401,{'WWW-Authenticate':'Bearer'});res.end();return;
    }
    if(req.method!=='POST'){res.writeHead(405,{Allow:'POST'});res.end();return;}
    const busy=()=>{res.writeHead(429,{'Retry-After':'2'});res.end();};
    if(this.active.size>=6)return busy();
    const stop=new AbortController();
    this.active.add(stop);
    const server=new Server({name:'chivesmcp',version:readFileSync(join(import.meta.dirname,'../../../../VERSION'),'utf8').trim()},{capabilities:{tools:{}}});
    const transport=new StreamableHTTPServerTransport({enableJsonResponse:true});
    const info=this.host.info();
    const spec=grant.readOnly?{command:info.mcp.command,args:info.mcp.args.slice(0,1)}:info.mcp;
    const restricted=grant.readOnly||!grant.pull;
    const privateTools=new Set(['chives_next_task','chives_answer','chives_task_tool']);
    let opening:ReturnType<typeof connect>|undefined;
    const client=async()=>{
      stop.signal.throwIfAborted();
      const c=await (opening??=this.checkout(grant.digest,spec));
      stop.signal.throwIfAborted();
      return c;
    };
    const abort=()=>{if(!res.writableFinished)stop.abort();};
    res.once('close',abort);
    server.setRequestHandler(ListToolsRequestSchema,async r=>{
      const result=await (await client()).listTools(r.params??{});
      return restricted?{...result,tools:result.tools.filter(t=>!privateTools.has(t.name))}:result;
    });
    server.setRequestHandler(CallToolRequestSchema,async r=>{
      if(restricted&&privateTools.has(r.params.name)){
        return {isError:true,content:[{type:'text' as const,text:'仅查询密钥不允许访问工作台任务。'}]};
      }
      return (await client()).callTool(r.params,undefined,{signal:stop.signal});
    });
    try{
      const body=await read();
      stop.signal.throwIfAborted();
      // Reserve two of the six worker slots for replies, tools and market reads.
      if(!restricted&&body.method==='tools/call'){
        const call=CallToolRequestSchema.safeParse(body);
        if(call.success&&call.data.params.name==='chives_next_task'){
          const seconds=call.data.params.arguments?.wait_seconds;
          if(typeof seconds==='number'&&seconds>0){
            if(this.polls.size>=4)return busy();
            this.polls.add(stop);
          }
        }
      }
      await server.connect(transport as Parameters<Server["connect"]>[0]);
      await transport.handleRequest(req,res,body);
      // The SDK can resolve after handing off the response, before Node flushes it.
      if(!res.writableFinished&&!res.destroyed)await finished(res,{cleanup:true,signal:stop.signal});
    }finally{
      res.off('close',abort);
      if(!res.writableFinished||res.statusCode!==200)stop.abort();
      await server.close().catch(()=>{});
      await opening?.then(c=>this.release(c,grant.digest,stop.signal)).catch(()=>{});
      this.polls.delete(stop);
      this.active.delete(stop);
      stop.abort();
    }
  }
}
