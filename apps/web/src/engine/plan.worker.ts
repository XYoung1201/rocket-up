import { MissionSim, type MissionConfig } from '@rocket-up/core';

// Worker 全局作用域与 Worker 对象的收发接口一致，避免引入 webworker 库污染主线程类型。
const scope = self as unknown as Worker;

scope.onmessage = (e: MessageEvent<MissionConfig>) => {
  try {
    scope.postMessage({ ok: true, plan: MissionSim.planAscent(e.data) });
  } catch (err) {
    scope.postMessage({ ok: false, error: (err as Error).message });
  }
};
