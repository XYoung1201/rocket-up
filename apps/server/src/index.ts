/**
 * Rocket Up 后端：HTTP API + WebSocket 实时仿真。
 *   GET  /api/health                         健康检查
 *   GET  /api/catalog                        火箭 / 卫星 / 发射场 / 目标轨道目录
 *   POST /api/plan                           上升段弹道规划（JSON 任务配置）
 *   GET  /api/sessions/:id/telemetry.csv     导出遥测历史
 *   WS   /ws                                 实时仿真会话
 * 生产模式下同时托管 apps/web/dist 静态文件。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { defaultMissionConfig, type MissionConfig } from '@rocket-up/core';
import { Session, catalog, type ClientMsg } from '@rocket-up/core';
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
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, sessions: sessions.size, uptime: process.uptime() });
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

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1 << 20 });
wss.on('connection', (ws) => {
  const session = new Session((msg) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  }, planAscentAsync);
  sessions.set(session.id, session);
  // 没有监听时，畸形帧或超长消息引发的错误会让整个进程退出
  ws.on('error', () => {});
  ws.on('message', (data) => {
    try {
      session.handle(JSON.parse(data.toString()) as ClientMsg);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: (e as Error).message }));
    }
  });
  ws.on('close', () => {
    session.dispose();
    sessions.delete(session.id);
  });
});

server.listen({ port: PORT, host: process.env.ROCKET_UP_HOST }, () => {
  console.log(`🚀 Rocket Up 仿真服务已启动：http://${process.env.ROCKET_UP_HOST ?? 'localhost'}:${PORT}  (WebSocket /ws)`);
});
