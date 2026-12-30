/**
 * Rocket Up 后端：HTTP API + WebSocket 实时仿真。
 *   GET  /api/health                         健康检查
 *   GET  /api/catalog                        火箭 / 卫星 / 发射场 / 目标轨道目录
 *   POST /api/plan                           上升段弹道规划（JSON 任务配置）
 *   GET  /api/sessions/:id/telemetry.csv     导出遥测历史
 *   WS   /ws                                 实时仿真会话
 * 生产模式下同时托管 apps/web/dist 静态文件。
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { defaultMissionConfig, type MissionConfig } from '@rocket-up/core';
import { Session, catalog, type ClientMsg } from '@rocket-up/core';
import { SessionKeeper } from './keeper.js';
import { planAscentAsync } from './planner.js';

const PORT = Number(process.env.PORT ?? 8787);
const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(here, '../../web/dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage, limit = 1 << 20): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST' });
      return res.end();
    }
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, sessions: sessions.size, held: keeper.size, uptime: process.uptime() });
    if (url.pathname === '/api/catalog') return json(res, 200, catalog());
    if (url.pathname === '/api/plan' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}') as Partial<MissionConfig>;
      const cfg = { ...defaultMissionConfig(), ...body, kickDeg: null };
      return json(res, 200, await planAscentAsync(cfg));
    }
    const m = url.pathname.match(/^\/api\/sessions\/([\w-]+)\/telemetry\.csv$/);
    if (m) {
      const s = sessions.get(m[1]);
      if (!s) return json(res, 404, { error: 'session not found' });
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="rocket-up-${m[1]}.csv"` });
      return res.end('\ufeff' + s.csv());
    }
    // 静态文件
    if (fs.existsSync(DIST)) {
      let p = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
      if (!p.startsWith(DIST)) return json(res, 403, { error: 'forbidden' });
      if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(DIST, 'index.html');
      res.writeHead(200, { 'content-type': MIME[path.extname(p)] ?? 'application/octet-stream', 'cache-control': p.endsWith('index.html') ? 'no-cache' : 'public, max-age=86400' });
      return fs.createReadStream(p).pipe(res);
    }
    json(res, 404, { error: 'not found（开发模式请访问 Vite 前端 http://localhost:5173）' });
  } catch (e) {
    json(res, 500, { error: (e as Error).message });
  }
});

const sessions = new Map<string, Session>();
const keeper = new SessionKeeper(Number(process.env.ROCKET_UP_KEEP_MS) || undefined);
/** 在线连接，键为重连令牌 */
const live = new Map<string, { ws: WebSocket; session: Session; missed: number }>();

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1 << 20 });
wss.on('connection', (ws, req) => {
  const send = (msg: unknown) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  };
  const q = new URL(req.url ?? '/', 'http://localhost').searchParams;
  const old = q.get('resume') ?? '';
  // 网络切换时客户端可能先于服务端发现断线，此时直接接管仍挂在旧连接上的会话
  const stale = live.get(old);
  if (stale) {
    live.delete(old);
    stale.ws.terminate();
  }
  const kept = stale?.session ?? keeper.take(old);
  const token = randomUUID();
  send({ type: 'token', token });
  if (kept) kept.attach(send, Number(q.get('era')) || 0, Number(q.get('after')) || 0);
  const session = kept ?? new Session(send, planAscentAsync);
  sessions.set(session.id, session);
  live.set(token, { ws, session, missed: 0 });
  // 没有监听时，畸形帧或超长消息引发的错误会让整个进程退出
  ws.on('error', () => {});
  ws.on('pong', () => {
    const x = live.get(token);
    if (x) x.missed = 0;
  });
  ws.on('message', (data) => {
    try {
      session.handle(JSON.parse(data.toString()) as ClientMsg);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: (e as Error).message }));
    }
  });
  ws.on('close', (code) => {
    if (!live.delete(token)) return; // 会话已被新连接接管
    sessions.delete(session.id);
    // 主动关闭页面时不必保留
    if (code === 1000 || code === 1001) session.dispose();
    else keeper.hold(token, session);
  });
});

/** 心跳：连续两次没有回应视为断线，停住它的仿真 */
const BEAT_MS = 15e3;
let beat = performance.now();
setInterval(() => {
  const late = performance.now() - beat > BEAT_MS * 1.3;
  beat = performance.now();
  // 本进程刚刚卡顿过，回应可能还在排队，这一轮不计
  if (late) return;
  for (const x of live.values()) {
    if (x.missed >= 2) x.ws.terminate();
    else {
      x.missed++;
      x.ws.ping();
    }
  }
}, BEAT_MS).unref();

server.listen({ port: PORT, host: process.env.ROCKET_UP_HOST }, () => {
  console.log(`🚀 Rocket Up 仿真服务已启动：http://${process.env.ROCKET_UP_HOST ?? 'localhost'}:${PORT}  (WebSocket /ws)`);
});
