import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const CHIVES_SERVER_PORT = 8880;

const backend = `http://127.0.0.1:${CHIVES_SERVER_PORT}`;

function localAccessGate(): Plugin {
  return {
    name: 'chives-local-access',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const path = new URL(request.url ?? '/', backend).pathname;
        if (path === '/api' || path.startsWith('/api/')) {
          next();
          return;
        }
        response.setHeader('Cache-Control', 'no-store');
        try {
          const result = await fetch(backend + '/api/local-access/check', {
            headers: {cookie: request.headers.cookie ?? ''},
            signal: AbortSignal.timeout(3000),
          });
          if (result.status === 204) { next(); return; }
          if (result.status === 401) {
            if (request.headers['sec-fetch-mode'] === 'navigate' ||
              request.headers.accept?.includes('text/html') || path === '/') {
              response.writeHead(303, {Location: '/api/local-access/login'});
              response.end();
            } else {
              response.writeHead(401);
              response.end();
            }
            return;
          }
        } catch {
          // Keep the workbench closed while the authentication service is unavailable.
        }
        response.writeHead(503);
        response.end('Chives service unavailable');
      });
    },
  };
}

export default defineConfig({
  plugins: [localAccessGate(), react()],
  server: {
    port: 8888,
    strictPort: true,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/midas-contrib/**', '**/data/**', '**/user-data/**', '**/public-data/**', '**/workspace/**', '**/runtime/**', '**/.credentials.yaml', '**/.credentials.yaml.*'],
    },
    proxy: {
      '/api/local-access': {target: backend, changeOrigin: false},
      '/api': backend
    }
  }
});
