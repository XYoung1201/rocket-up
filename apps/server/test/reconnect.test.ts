import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Session, type AscentPlan } from '@rocket-up/core';
import { SessionKeeper } from '../src/keeper';

const root = fileURLToPath(new URL('..', import.meta.url));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KEEP = 2500;
let proc: ChildProcess;
let port = 0;

interface Client {
  ws: WebSocket;
  msgs: any[];
  until(test: (m: any) => boolean): Promise<any>;
  send(o: unknown): void;
}
function client(query = ''): Client {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`);
  const msgs: any[] = [];
  const waiting = new Set<() => void>();
  ws.on('message', (d) => {
    msgs.push(JSON.parse(d.toString()));
    waiting.forEach((f) => f());
  });
  ws.on('error', () => {});
  return {
    ws, msgs,
    send: (o) => ws.send(JSON.stringify(o)),
    until: (test) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('等待消息超时')), 15000);
        const look = () => {
          const m = msgs.find(test);
          if (!m) return;
          clearTimeout(timer);
          waiting.delete(look);
          resolve(m);
        };
        waiting.add(look);
        look();
      }),
  };
}
const health = async () => (await fetch(`http://127.0.0.1:${port}/api/health`)).json() as Promise<{ sessions: number; held: number }>;

/** 建立会话并直接入轨，飞过 t 秒 */
async function fly(t = 1) {
  const c = client();
  const { token } = await c.until((m) => m.type === 'token');
  const hello = await c.until((m) => m.type === 'hello');
  c.send({ type: 'command', command: { cmd: 'inject', hp: 400, ha: 400, inc: 30, raan: 0 } });
  await c.until((m) => m.type === 'tm' && m.tm.phase === 'ORBIT' && m.tm.t > t);
  const last = c.msgs.filter((m) => m.type === 'tm').at(-1).tm.t as number;
  const seen = c.msgs.flatMap((m) => m.events ?? []).at(-1).id as number;
  return { c, token: token as string, id: hello.sessionId as string, era: hello.era as number, last, seen };
}
const query = (x: { token: string; era: number; seen: number }) => `?resume=${x.token}&era=${x.era}&after=${x.seen}`;

beforeAll(async () => {
  port = await new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
  proc = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: root, env: { ...process.env, PORT: String(port), ROCKET_UP_HOST: '127.0.0.1', ROCKET_UP_KEEP_MS: String(KEEP) }, stdio: 'ignore' });
  for (let i = 0; i < 200; i++) {
    if (await health().then(() => true, () => false)) return;
    await wait(100);
  }
  throw new Error('服务没有启动');
}, 30000);
afterAll(() => void proc?.kill());

describe('断线重连', { timeout: 30000 }, () => {
  it('断线期间仿真暂停，重连后从原处继续，事件不重复', async () => {
    const a = await fly();
    a.c.ws.terminate();
    await wait(1200);
    expect((await health()).held).toBeGreaterThan(0);
    const b = client(query(a));
    await b.until((m) => m.type === 'resumed');
    const { tm } = await b.until((m) => m.type === 'tm');
    expect(tm.phase).toBe('ORBIT');
    expect(tm.t).toBeGreaterThanOrEqual(a.last);
    expect(tm.t - a.last).toBeLessThan(0.8);
    await b.until((m) => m.type === 'tm' && m.tm.t > tm.t + 0.5);
    expect(b.msgs.some((m) => m.type === 'hello')).toBe(false);
    expect(b.msgs.flatMap((m) => m.events ?? []).every((e) => e.id > a.seen)).toBe(true);
    b.ws.close(1000);
  });
  it('旧连接还没断开时，新连接直接接管', async () => {
    const a = await fly();
    const gone = new Promise((r) => a.c.ws.on('close', r));
    const b = client(query(a));
    await b.until((m) => m.type === 'resumed');
    await gone;
    await wait(200);
    const n = b.msgs.length;
    await wait(300);
    expect(b.msgs.length).toBeGreaterThan(n);
    b.ws.close(1000);
  });
  it('没看到的事件会补发，任务换过则整体重来', async () => {
    const a = await fly();
    a.c.ws.terminate();
    await wait(200);
    const b = client(`?resume=${a.token}&era=${a.era}&after=0`);
    const { token } = await b.until((m) => m.type === 'token');
    await b.until((m) => m.type === 'tm' && m.events.length > 0 && m.events.some((e: any) => e.id <= a.seen));
    b.ws.terminate();
    await wait(200);
    const c = client(`?resume=${token}&era=${a.era + 5}&after=${a.seen}`);
    expect((await c.until((m) => m.type === 'hello')).sessionId).toBe(a.id);
    c.ws.close(1000);
  });
  it('超时、令牌不对或主动关闭后得到新会话', async () => {
    const a = await fly();
    a.c.ws.terminate();
    await wait(KEEP + 600);
    const b = client(query(a));
    expect((await b.until((m) => m.type === 'hello')).sessionId).not.toBe(a.id);
    b.ws.close(1000);
    const c = await fly();
    c.c.ws.close(1001);
    await wait(300);
    const d = client(query(c));
    expect((await d.until((m) => m.type === 'hello')).sessionId).not.toBe(c.id);
    d.ws.close(1000);
  });
  it('畸形帧只断开这一条连接，服务照常', async () => {
    const a = client();
    await a.until((m) => m.type === 'hello');
    (a.ws as any)._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    await new Promise((r) => a.ws.on('close', r));
    expect((await health()).sessions).toBeGreaterThanOrEqual(0);
  });
});

describe('会话保留', () => {
  const make = () => new Session(() => {}, () => new Promise<AscentPlan>(() => {}));
  it('数量有上限，先放弃还没发射的，再放弃最早断开的', () => {
    const k = new SessionKeeper(1000, 2);
    const [a, b, c, d] = [make(), make(), make(), make()];
    for (const s of [a, c, d]) s.sim.command({ cmd: 'inject', hp: 400, ha: 400, inc: 30, raan: 0 });
    k.hold('a', a);
    k.hold('b', b);
    k.hold('c', c);
    expect(k.size).toBe(2);
    expect(k.take('b')).toBeNull();
    k.hold('d', d);
    expect(k.take('a')).toBeNull();
    expect(k.take('c')).toBe(c);
    expect(k.take('d')).toBe(d);
    expect(k.size).toBe(0);
  });
});
