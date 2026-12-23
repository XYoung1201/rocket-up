/**
 * 内置仿真引擎：在浏览器 Worker 中运行与后端相同的 Session。
 * 静态托管（无 Node 后端）或后端不可达时由 net.ts 自动启用。
 */
import { Session, type AscentPlan, type ClientMsg, type MissionConfig } from '@rocket-up/core';

// Worker 全局作用域与 Worker 对象的收发接口一致，避免引入 webworker 库污染主线程类型。
const scope = self as unknown as Worker;

let current: Worker | null = null;
/** 弹道寻优耗时数秒，放进子 Worker，避免阻塞遥测节拍。新的规划会终止旧的。 */
function plan(cfg: MissionConfig): Promise<AscentPlan> {
  current?.terminate();
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./plan.worker.ts', import.meta.url), { type: 'module' });
    const timer = setTimeout(() => {
      w.terminate();
      reject(new Error('规划超时'));
    }, 90000);
    current = w;
    w.onmessage = (e: MessageEvent<{ ok: boolean; plan?: AscentPlan; error?: string }>) => {
      clearTimeout(timer);
      w.terminate();
      if (current === w) current = null;
      if (e.data.ok && e.data.plan) resolve(e.data.plan);
      else reject(new Error(e.data.error ?? 'unknown'));
    };
    w.onerror = (e) => {
      clearTimeout(timer);
      w.terminate();
      reject(new Error(e.message || '规划线程出错'));
    };
    w.postMessage(cfg);
  });
}

let session: Session | null = null;
scope.onmessage = (e: MessageEvent<ClientMsg | { type: 'start'; config?: Partial<MissionConfig> }>) => {
  const m = e.data;
  if (m.type === 'start') {
    session?.dispose();
    session = new Session((msg) => scope.postMessage(msg), plan, m.config);
    return;
  }
  session?.handle(m);
};
