import http from 'node:http';
import {promises as fs, createReadStream} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {createHmac,createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {createGzip} from 'node:zlib';
import {pipeline} from 'node:stream';
export async function createGateway(opts={}){
const mount=opts.mount??'/chives';
if(!/^\/[a-z0-9][a-z0-9_-]{0,62}$/i.test(mount))throw Error('Invalid public path');
const root=opts.root??process.env.CHIVES_ENTRY_ROOT ?? fileURLToPath(new URL('../',import.meta.url));
const assets=join(root,'scripts/private-login');
const workbench={hostname:'127.0.0.1',port:opts.upstreamPort??8888};
const port=opts.port??Number(process.env.CHIVES_PUBLIC_PORT ?? 25829);
const origin=opts.origin??process.env.CHIVES_PUBLIC_ORIGIN;
if(!origin||new URL(origin).protocol!=='https:'||new URL(origin).origin!==origin)throw Error('Set the HTTPS origin for this public entry');
if(!opts.credentials&&!process.env.CHIVES_ENTRY_CREDENTIALS)throw Error('Public entry credentials are required');
const credentials=opts.credentials??JSON.parse(await fs.readFile(process.env.CHIVES_ENTRY_CREDENTIALS,'utf8'));
const salt=Buffer.from(credentials.salt,'hex'), digest=Buffer.from(credentials.digest,'hex');
if(salt.length!==16 || digest.length!==32) throw Error('Invalid gateway credentials');
const derive=promisify(scrypt);
const proxyAuth=createHash('sha256').update('chives-public-proxy:').update(credentials.digest).digest('hex');
const sessionCookie='__Secure-chives';
const scope='; Path='+mount+'/; HttpOnly; Secure; SameSite=Strict';
const sessions=new Map(), attempts=new Map();
const types={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',svg:'image/svg+xml',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',woff2:'font/woff2',json:'application/json'};
const publicFiles=new Map(['login.css','chart.js','offline-reconnect.js'].map(name=>['/chives/entry/'+name,join(assets,name)]));

publicFiles.set('/chives/entry/logo.svg',join(root,'apps/web/public/chives.svg'));
const login=await fs.readFile(join(assets,'login.html'),'utf8');
const offlinePanel=await fs.readFile(join(assets,'offline-panel.html'),'utf8');
const loginPanel=await fs.readFile(join(assets,'login-panel.html'),'utf8');
const loginPolicy="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const sweep=setInterval(()=>{
  const now=Date.now();
  for(const [k,t] of sessions) if(t<=now) sessions.delete(k);
  for(const [k,a] of attempts) if(a.expiry<=now) attempts.delete(k);
},60000).unref();
function finish(res,status,body=''){res.statusCode=status;res.end(body);}
function showLogin(res,status=200,message='',panel=loginPanel){
  res.setHeader('Content-Type',types.html);
  res.setHeader('Content-Security-Policy',loginPolicy);
  finish(res,status,login.replace('{{PANEL}}',panel).replace('{{ERROR}}',message).replaceAll('/chives/',mount+'/'));
}
async function streamFile(req,res,path,{compress=false}={}){
  let stat;
  try {stat=await fs.stat(path);} catch {return finish(res,404);}
  if(!stat.isFile())return finish(res,404);
  res.setHeader('Content-Type',types[path.split('.').pop()] ?? 'application/octet-stream');
  if(compress)res.setHeader('Vary','Accept-Encoding');
  const gzip=compress && /(?:^|,)\s*gzip\s*(?:;\s*q=(?:1(?:\.0+)?|0\.\d*[1-9]\d*))?\s*(?:,|$)/i.test(req.headers['accept-encoding']??'');
  if(gzip)res.setHeader('Content-Encoding','gzip');
  else res.setHeader('Content-Length',stat.size);
  if(req.method==='HEAD')return res.end();
  if(gzip)return pipeline(createReadStream(path),createGzip(),res,()=>{});
  const stream=createReadStream(path);
  stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
}
async function workbenchOnline() {
  return new Promise(resolve => {
    const req=http.get({...workbench, path:'/api/health', headers:{host:'127.0.0.1:'+workbench.port}, signal:AbortSignal.timeout(3000)}, up => {
      let body='';
      up.setEncoding('utf8');
      up.on('data', chunk => {
        body+=chunk;
        if(body.length>1024) req.destroy(new Error('invalid health response'));
      });
      up.on('error', () => resolve(false));
      up.on('end', () => {
        try {resolve(up.statusCode===200 && JSON.parse(body).ok===true);}
        catch {resolve(false);}
      });
    });
    req.on('error', () => resolve(false));
  });
}
function forward(req,res,path,{staticFile=false}={}){
  const headers={host:'127.0.0.1:'+workbench.port,'x-chives-public-auth':proxyAuth};
  for(const name of ['accept','content-type','content-length','last-event-id','range','if-none-match',
    'if-modified-since','if-range','x-chives-meeting','x-chives-kernel-manager','sec-fetch-site','x-file-name']) {
    if(req.headers[name]) headers[name]=req.headers[name];
  }
  // The gateway authenticates the public session and validates the origin before proxying.
  if(req.headers.origin) headers.origin=req.headers.origin===origin?'http://127.0.0.1:'+workbench.port:req.headers.origin;
  if(path==='/api/settings/desk/data-market' && req.headers.origin===origin)headers['x-chives-market-origin']=origin;
  const remote=http.request({...workbench,method:req.method,path,headers},up=>{
    for(const key of ['content-type','content-disposition','content-length','content-range','content-encoding','etag','last-modified','vary','accept-ranges','retry-after']) {
      if(up.headers[key])res.setHeader(key,up.headers[key]);
    }
    // Files produced by a bot may contain HTML or SVG. Give them an opaque origin.
    const pdf=up.headers['content-type']?.split(';',1)[0]?.trim().toLowerCase()==='application/pdf';
    if(pdf)res.setHeader('Content-Security-Policy',"frame-ancestors 'self'");
    else if(!staticFile)res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'");
    res.writeHead(up.statusCode);res.flushHeaders();up.on('error',()=>res.destroy());up.pipe(res);
    res.on('close',()=>up.destroy());
  });
  remote.on('error',()=>res.headersSent?res.destroy():finish(res,503,'工作台暂时离线'));
  res.on('close',()=>remote.destroy());req.pipe(remote);
}
async function handle(req,res){
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  const {pathname,search,searchParams}=new URL(req.url,'http://localhost');
  if(pathname!==mount&&!pathname.startsWith(mount+'/'))return finish(res,404);
  const p='/chives'+pathname.slice(mount.length);
  if(opts.proof&&req.method==='GET'&&p==='/chives/entry/probe'){
    const challenge=searchParams.get('nonce')??'';
    if(!/^[a-f0-9]{48}$/.test(challenge))return finish(res,400);
    return finish(res,200,createHmac('sha256',opts.proof).update(challenge).digest('hex'));
  }
  const read=['GET','HEAD'].includes(req.method);
  if(p==='/chives' && read){res.setHeader('Location',mount+'/');return finish(res,308);}
  if(!p.startsWith('/chives/'))return finish(res,404);
  if(p==='/chives/api/public-access' || p.startsWith('/chives/api/public-access/'))return finish(res,404);
  if(!read && (req.headers.origin!==origin || req.headers['sec-fetch-site']==='cross-site'))return finish(res,403);
  if(read && p==='/chives/entry/H00985.json'){
    try{
      const snapshot=JSON.parse(await fs.readFile(join(opts.home??root,'runtime/marketdata/H00985.json'),'utf8'));
      if(snapshot.code==='H00985'&&snapshot.provider==='https://www.csindex.com.cn/csindex-home/perf/index-perf'){
        const points=Object.entries(snapshot.closes).filter(([day,v])=>/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(v)&&v>0)
          .sort(([a],[b])=>a.localeCompare(b)).slice(-485);
        if(points.length>1){
          res.setHeader('Content-Type','application/json; charset=utf-8');
          res.setHeader('Cache-Control','no-store');
          res.end(req.method==='HEAD'?undefined:JSON.stringify({symbol:'H00985',sourceName:'中证指数',points}));
          return;
        }
      }
    }catch{/* The bundled dated sample is usable before the first refresh. */}
    return streamFile(req,res,join(assets,'H00985.json'));
  }
  if(read && publicFiles.has(p))return streamFile(req,res,publicFiles.get(p));
  if(read && p==='/chives/provider-callback.html')return forward(req,res,p.slice('/chives'.length)+search,{staticFile:true});
  const token=(req.headers.cookie??'').split(';').map(v=>v.trim()).find(v=>v.startsWith(sessionCookie+'='))?.slice(sessionCookie.length+1);
  if(p==='/chives/login' && req.method==='POST'){
    if(req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded')return finish(res,415);
    const ip=req.headers['x-chives-client']??'loopback';
    let attempt=attempts.get(ip);
    if(!attempt || attempt.expiry<=Date.now()){attempt={count:0,expiry:Date.now()+300000};attempts.set(ip,attempt);}
    if(attempt.count>=10){res.setHeader('Retry-After',Math.max(1,Math.ceil((attempt.expiry-Date.now())/1000)));return showLogin(res,429,'尝试次数过多，请稍后再试。');}
    let size=0,chunks=[];for await(const chunk of req){size+=chunk.length;if(size>4096)return finish(res,413);chunks.push(chunk);}
    const password=new URLSearchParams(Buffer.concat(chunks).toString()).get('password')??'';
    attempt.count++;
    if(!password || password.length>256 || !timingSafeEqual(await derive(password,salt,32),digest))return showLogin(res,401,'密码有误，请再试一次。');
    attempts.delete(ip);sessions.delete(token);
    const key=randomBytes(32).toString('base64url');
    sessions.set(key,Date.now()+12*3600000);res.setHeader('Set-Cookie',sessionCookie+'='+key+scope+'; Max-Age=43200');
    res.setHeader('Location',mount+'/');return finish(res,303);
  }
  if(p==='/chives/logout' && req.method==='POST'){
    sessions.delete(token);res.setHeader('Set-Cookie',sessionCookie+'='+scope+'; Max-Age=0');res.setHeader('Location',mount+'/');return finish(res,303);
  }
  if(!(sessions.get(token)>Date.now()))return p==='/chives/' && read?showLogin(res):finish(res,401);
  if(p==='/chives/api/local-access' || p.startsWith('/chives/api/local-access/'))return finish(res,404);
  if(p.startsWith('/chives/api/chivesmcp/')||p.startsWith('/chives/api/settings/desk/zip-backup'))return finish(res,403);
  if(p.startsWith('/chives/api/')){
    const portrait=read && /^\/chives\/api\/internal\/style-portraits\/[a-z0-9-]+\.jpg$/.test(p);
    if(p.startsWith('/chives/api/internal/') && !portrait)return finish(res,403);
    return forward(req,res,p.slice('/chives'.length)+search);
  }
  if(!read)return finish(res,405);
  res.setHeader('Content-Security-Policy',"frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
  if(p==='/chives/'){
    if(!await workbenchOnline()){
      res.setHeader('Retry-After','10');
      return showLogin(res,503,'',offlinePanel);
    }
    return forward(req,res,'/'+search,{staticFile:true});
  }
  if(/^\/chives\/(?:chives\.svg|(?:holdings-securities|market-news)\.json|(?:assets|bot-portraits|providers|kernels)\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:js|css|svg|png|jpe?g|webp|woff2|json))$/.test(p))
    return forward(req,res,p.slice('/chives'.length)+search,{staticFile:true});
  return finish(res,404);
}
const server=http.createServer((req,res)=>handle(req,res).catch(()=>res.headersSent?res.destroy():finish(res,500)));
server.on('close',()=>clearInterval(sweep));
await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',()=>{server.off('error',fail);ok();});});
server.probeCookie=()=>{const key=randomBytes(32).toString('base64url');sessions.set(key,Date.now()+15000);return sessionCookie+'='+key;};
return server;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await createGateway();
