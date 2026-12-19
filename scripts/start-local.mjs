/** Windows 本地启动器。复用已有的 Rocket Up 服务，避免重复监听同一个端口。 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 需要是 1 到 65535 的整数');
const address = 'http://127.0.0.1:' + port;

async function running() {
  try {
    const response = await fetch(address + '/api/health', { signal: AbortSignal.timeout(1200) });
    const health = await response.json();
    if (!health.ok || typeof health.sessions !== 'number') return false;
    const page = await fetch(address, { signal: AbortSignal.timeout(1200) });
    return page.ok && (await page.text()).includes('<title>Rocket Up');
  } catch {
    return false;
  }
}

if (!(await running())) {
  process.env.ROCKET_UP_HOST = '127.0.0.1';
  const server = new URL('../apps/server/dist/index.mjs', import.meta.url);
  await import(existsSync(server) ? server.href : '../apps/server/src/index.ts');
  for (let i = 0; i < 20 && !(await running()); i++) await delay(150);
  if (!(await running())) throw new Error('启动失败，请检查端口和前端构建');
  console.log('保持此窗口开启。按 Ctrl+C 停止本地仿真。');
}
console.log(address);
if (process.platform === 'win32' && !process.argv.includes('--no-browser')) {
  const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', address], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  browser.on('error', () => console.log('请打开 ' + address));
  browser.unref();
}
