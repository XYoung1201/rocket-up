import { parentPort, workerData } from 'node:worker_threads';
import { MissionSim, type MissionConfig } from '@rocket-up/core';

try {
  const plan = MissionSim.planAscent(workerData as MissionConfig);
  parentPort?.postMessage({ ok: true, plan });
} catch (e) {
  parentPort?.postMessage({ ok: false, error: (e as Error).message });
}
