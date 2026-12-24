import {createReadStream, existsSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {resolve, extname, sep} from 'node:path';
import type {ServerResponse} from 'node:http';

const types:Record<string,string>={
  '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2',
  '.webp':'image/webp','.jpg':'image/jpeg','.json':'application/json','.txt':'text/plain; charset=utf-8'
};
export function workbench(root:string,ideasEnabled=true){
  const version=readFileSync(resolve(root,'VERSION'),'utf8').trim();

  function serve(path:string,method:string,res:ServerResponse){
    if(path.startsWith('/api/')||!['GET','HEAD'].includes(method))return false;
    const dir=resolve(root,path==="/manual.html"?"apps/web/public":"apps/web/dist");
    const target=resolve(dir,path==='/'?'index.html':decodeURIComponent(path.slice(1)));
    const type=types[extname(target)];
    if(!type || !target.startsWith(dir+sep)||!existsSync(target)||
      !realpathSync(target).startsWith(dir+sep)||!statSync(target).isFile())return false;
    res.setHeader('Content-Type',type);
    res.setHeader('Cache-Control',path.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-cache');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    if(method==='HEAD')res.end();
    else if(!ideasEnabled&&target===resolve(dir,'index.html'))
      res.end(readFileSync(target,'utf8').replace('<head>','<head><meta name="chives-ideas" content="off">'));
    else createReadStream(target).on('error',()=>res.destroy()).pipe(res);
    return true;
  }
  return {serve,version};
}
