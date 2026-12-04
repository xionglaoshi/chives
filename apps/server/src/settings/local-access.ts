import {createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Store} from '../store/index.js';

export function fromPublicGateway(request: IncomingMessage) {
  const supplied = request.headers['x-chives-public-auth'];
  if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  try {
    const file=process.env.CHIVES_ENTRY_CREDENTIALS;
    if(!file)return false;
    const {digest} = JSON.parse(readFileSync(file,'utf8'));
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return false;
    const expected = createHash('sha256').update('chives-public-proxy:').update(digest).digest();
    return timingSafeEqual(expected, Buffer.from(supplied, 'hex'));
  } catch {
    return false;
  }
}

// A previous local password no longer participates in access control. The service binds only to loopback.
export function localAccess(store:Store){
  if(store.settings.get('workbench.local-access')!==undefined)store.settings.delete('workbench.local-access');
  return (request:IncomingMessage,response:ServerResponse,path:string,method:string)=>{
    const peer=request.socket.remoteAddress;
    if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer??'')){
      response.writeHead(403);response.end();return true;
    }
    // CLI calls have no browser origin. Keep browser writes confined to the loopback workbench.
    if(!['GET','HEAD','OPTIONS'].includes(method)){
      const origin=request.headers.origin;
      let allowed=true;
      if(origin){try{const u=new URL(origin);allowed=['http:','https:'].includes(u.protocol)&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&
          (u.host===request.headers.host||['8888','8880'].includes(u.port));}catch{allowed=false;}}
      if(!allowed||request.headers['sec-fetch-site']==='cross-site'){response.writeHead(403);response.end();return true;}
    }
    if(path!=='/api/local-access'&&!path.startsWith('/api/local-access/'))return false;
    response.setHeader('Cache-Control','no-store');
    if(path==='/api/local-access/check'&&method==='GET')response.writeHead(204);
    else if(path==='/api/local-access/login'&&(method==='GET'||method==='HEAD'))response.writeHead(303,{Location:'/'});
    else response.writeHead(410);
    response.end();return true;
  };
}
