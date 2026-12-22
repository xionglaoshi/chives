import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const port=Number(process.env.CHIVES_PORT?.trim()||8888);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('CHIVES_PORT 无效');
const backend='http://127.0.0.1:'+port;
const proxy={'/api':{target:backend,changeOrigin:false}};

export default defineConfig({
  base: './',
  plugins: [react()],
  preview: {host:'127.0.0.1',proxy,headers: {'Cache-Control': 'no-store'}},
  server: {
    host: '127.0.0.1',
    port: 18981,
    strictPort: true,
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/midas-contrib/**', '**/data/**', '**/user-data/**', '**/public-data/**', '**/workspace/**', '**/runtime/**', '**/.credentials.yaml', '**/.credentials.yaml.*'],
    },
    proxy
  }
});
