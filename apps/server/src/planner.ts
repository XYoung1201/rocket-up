/**
 * 上升段弹道寻优放在 worker 线程里执行，避免阻塞遥测推送。
 */
import { Worker } from 'node:worker_threads';
import type { AscentPlan, MissionConfig } from '@rocket-up/core';

// 源码工作区由 tsx 加载，离线包的主线程和规划线程均为原生 ESM。
const source = import.meta.url.endsWith('.ts');
const workerUrl = new URL(source ? './plan-worker.ts' : './plan-worker.mjs', import.meta.url);

export function planAscentAsync(cfg: MissionConfig): Promise<AscentPlan> {
  return new Promise((resolve, reject) => {
    const w = new Worker(workerUrl, { workerData: cfg, execArgv: source ? ['--import', 'tsx'] : [] });
    const timer = setTimeout(() => {
      void w.terminate();
      reject(new Error('规划超时'));
    }, 60000);
    w.once('message', (m: { ok: boolean; plan?: AscentPlan; error?: string }) => {
      clearTimeout(timer);
      void w.terminate();
      if (m.ok && m.plan) resolve(m.plan);
      else reject(new Error(m.error ?? 'unknown'));
    });
    w.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
