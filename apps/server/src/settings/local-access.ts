import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Store } from '../store/index.js';

const derive = promisify(scrypt);
const key = 'workbench.local-access';
const base = '/api/local-access';
const cookieName = 'chives_local_session';
const sessionLifetime = 12 * 3600;
const assetTypes: Record<string, string> = {
  'login.css': 'text/css', 'chart.js': 'text/javascript',
  'csi300.json': 'application/json', 'logo.svg': 'image/svg+xml',
};

function send(response: ServerResponse, status: number, message?: string) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
  response.end(message ? JSON.stringify({error: {message}}) : undefined);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!);
}

async function form(request: IncomingMessage) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) return undefined;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString());
}

export function localAccess(store: Store, repoRoot: string, name: () => string, onChange: () => void) {
  let credential = store.settings.get<{salt: string; hash: string}>(key);
  const sessions = new Map<string, {expires: number; streams: Set<ServerResponse>}>();
  let attempts = 0;
  let retryAt = 0;
  const assets = join(repoRoot, 'deploy/public');
  const chart = join(repoRoot, 'public-data/mechanical-cache/market/login-chart/csi300.json');

  function cookie(response: ServerResponse, value: string, age: number) {
    response.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}`);
  }

  function fromPublicGateway(request: IncomingMessage) {
    const supplied = request.headers['x-chives-public-auth'];
    if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/.test(supplied)) return false;
    try {
      const {digest} = JSON.parse(readFileSync(process.env.CHIVES_ENTRY_CREDENTIALS ??
        join(homedir(), '.agents/credentials/chives-public-entry.json'), 'utf8'));
      if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return false;
      const expected = createHash('sha256').update('chives-public-proxy:').update(digest).digest();
      return timingSafeEqual(expected, Buffer.from(supplied, 'hex'));
    } catch {
      return false;
    }
  }

  function showLogin(request: IncomingMessage, response: ServerResponse, status = 200, error = '') {
    const panel = readFileSync(join(assets, 'login-panel.html'), 'utf8')
      .replace('<label for="password">', () =>
        `<label for="username">用户名</label><input id="username" name="username" autocomplete="username" value="${escapeHtml(name() || '本机用户')}" readonly><label for="password">`)
      .replace('{{ERROR}}', error);
    const html = readFileSync(join(assets, 'login.html'), 'utf8')
      .replaceAll('/chives/entry/', base + '/entry/')
      .replace('{{PANEL}}', () => panel
        .replace('/chives/entry/logo.svg', base + '/entry/logo.svg')
        .replace('action="/chives/login"', `action="${base}/login"`));
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    response.writeHead(status, {'Content-Type': 'text/html; charset=utf-8'});
    response.end(request.method === 'HEAD' ? undefined : html);
  }

  return async (request: IncomingMessage, response: ServerResponse, path: string, method: string) => {
    const isEntry = path === base || path.startsWith(base + '/');
    if (!credential && !isEntry) return false;
    if (path === '/api/health' || path.startsWith('/api/internal/')) return false;
    response.setHeader('Cache-Control', 'no-store');
    const token = /(?:^|;\s*)chives_local_session=([\w-]+)(?:;|$)/.exec(request.headers.cookie ?? '')?.[1];
    const session = token ? sessions.get(token) : undefined;
    const unlocked = !credential || (session?.expires ?? 0) > Date.now();
    if (!isEntry) {
      if (unlocked && session && path === '/api/events' && method === 'GET') {
        session.streams.add(response);
        response.once('close', () => session.streams.delete(response));
      }
      if (unlocked || fromPublicGateway(request)) return false;
      send(response, 401, '请先输入本地访问密码');
      return true;
    }
    const origin = request.headers.origin;
    if (method === 'POST' && (request.headers['sec-fetch-site'] === 'cross-site' ||
      (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`))) {
      send(response, 403, '请从本地工作台访问');
      return true;
    }

    const asset = path.slice((base + '/entry/').length);
    if (path.startsWith(base + '/entry/') && Object.hasOwn(assetTypes, asset) && ['GET', 'HEAD'].includes(method)) {
      const file = asset === 'logo.svg' ? join(repoRoot, 'apps/web/public/chives.svg')
        : asset === 'csi300.json' && existsSync(chart) ? chart : join(assets, asset);
      const data = readFileSync(file);
      response.writeHead(200, {'Content-Type': assetTypes[asset]!, 'X-Content-Type-Options': 'nosniff'});
      response.end(method === 'HEAD' ? undefined : data);
    } else if (path === base + '/check' && method === 'GET') {
      send(response, unlocked ? 204 : 401);
    } else if (path === base + '/logout' && method === 'POST') {
      if (token) sessions.delete(token);
      for (const stream of session?.streams ?? []) stream.end();
      cookie(response, '', 0);
      send(response, 204);
    } else if (path === base + '/login' && ['GET', 'HEAD'].includes(method)) {
      if (unlocked) { response.writeHead(303, {Location: '/'}); response.end(); }
      else showLogin(request, response);
    } else if (path === base + '/login' && method === 'POST') {
      if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
        send(response, 415);
        return true;
      }
      const password = (await form(request))?.get('password');
      const current = credential;
      if (Date.now() >= retryAt) { attempts = 0; retryAt = Date.now() + 300_000; }
      if (current && attempts >= 10) {
        response.setHeader('Retry-After', Math.ceil((retryAt - Date.now()) / 1000));
        showLogin(request, response, 429, '尝试次数过多，请稍后再试。');
      } else {
        if (current) attempts++;
        if (current && (!password || password.length > 256 ||
          !timingSafeEqual(await derive(password, Buffer.from(current.salt, 'hex'), 32) as Buffer,
            Buffer.from(current.hash, 'hex')) || credential !== current)) {
          showLogin(request, response, 401, '密码有误，请再试一次。');
        } else {
          attempts = 0;
          for (const [id, active] of sessions) if (active.expires <= Date.now()) sessions.delete(id);
          if (token) sessions.delete(token);
          const session = randomBytes(32).toString('base64url');
          sessions.set(session, {expires: Date.now() + sessionLifetime * 1000, streams: new Set()});
          cookie(response, session, sessionLifetime);
          response.writeHead(303, {Location: '/'});
          response.end();
        }
      }
    } else if (path === base + '/settings' && unlocked &&
      request.headers['x-chives-kernel-manager'] === 'local' && ['GET', 'POST'].includes(method)) {
      if (method === 'GET') {
        response.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
        response.end(JSON.stringify({enabled: Boolean(credential)}));
      } else if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
        send(response, 415, '请求格式有误');
      } else {
        const before = credential;
        const password = (await form(request))?.get('password');
        if (password == null || password.length > 256 || (password && !password.trim())) {
          send(response, 400, '请输入 1 到 256 个字符的密码');
          return true;
        }
        const salt = randomBytes(16);
        const next = password ? {
          salt: salt.toString('hex'), hash: (await derive(password, salt, 32) as Buffer).toString('hex'),
        } : undefined;
        if (credential !== before || (before && (!token || (sessions.get(token)?.expires ?? 0) <= Date.now()))) {
          send(response, 409, '登录状态已改变，请刷新后重试');
          return true;
        }
        if (next) store.settings.set(key, next);
        else store.settings.delete(key);
        credential = next;
        sessions.clear();
        onChange();
        attempts = 0;
        cookie(response, '', 0);
        send(response, 204);
      }
    } else {
      send(response, unlocked ? 404 : 401, '请从本地工作台访问');
    }
    return true;
  };
}
