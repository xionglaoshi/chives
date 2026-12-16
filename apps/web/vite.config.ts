import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const CHIVES_SERVER_PORT = 8880;

const backend = `http://127.0.0.1:${CHIVES_SERVER_PORT}`;

function currentWorkbenchBuild(): Plugin {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const run = promisify(execFile);
  let refresh: Promise<unknown> | undefined;
  return {
    name: 'chives-current-workbench-build',
    configurePreviewServer(server) {
      if (process.env.CHIVES_SHARED_FRONTEND !== '1') return;
      server.middlewares.use(async (request, response, next) => {
        const path = new URL(request.url ?? '/', backend).pathname;
        if (path !== '/' && path !== '/index.html') return next();
        try {
          refresh ??= run(root + '.venv/bin/python', [root + 'scripts/refresh-public-build.py'], {
            timeout: 60_000,
          }).finally(() => { refresh = undefined; });
          await refresh;
          next();
        } catch (error) {
          server.config.logger.error(String(error));
          if (existsSync(root + 'runtime/public-dist/index.html')) {
            response.setHeader('X-Chives-Frontend', 'last-successful-build');
            return next();
          }
          response.writeHead(503, {'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8'});
          response.end('当前源码构建失败，工作台暂不可用。');
        }
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [ currentWorkbenchBuild(), react()],
  preview: {headers: {'Cache-Control': 'no-store'}},
  server: {
    port: 8888,
    strictPort: true,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/midas-contrib/**', '**/data/**', '**/user-data/**', '**/public-data/**', '**/workspace/**', '**/runtime/**', '**/.credentials.yaml', '**/.credentials.yaml.*'],
    },
    proxy: {
      '/api/public-access': {target: backend, changeOrigin: false},
      '/api': {target: backend, changeOrigin: false}
    }
  }
});
