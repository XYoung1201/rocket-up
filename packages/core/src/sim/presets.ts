import { LAUNCHER_PRESETS } from '../vehicle/launcher';
import { SATELLITE_PRESETS } from '../vehicle/spacecraft';
import type { MissionConfig, TargetConfig, EnvOptions } from './types';

export const TARGET_PRESETS: (TargetConfig & { id: string; desc: string })[] = [
  { id: 'leo400', name: 'LEO 400 km', perigeeAlt: 400, apogeeAlt: 400, inc: 41.5, desc: '近地圆轨道，直接入轨' },
  { id: 'leo250', name: 'LEO 250 km', perigeeAlt: 250, apogeeAlt: 250, inc: 42.0, desc: '低轨停泊轨道' },
  { id: 'sso600', name: 'SSO 600 km', perigeeAlt: 600, apogeeAlt: 600, inc: 97.8, desc: '太阳同步，两次点火入轨' },
  { id: 'gto', name: 'GTO 200 × 35786 km', perigeeAlt: 200, apogeeAlt: 35786, inc: 28.5, desc: '地球同步转移轨道' },
  { id: 'meo', name: 'MEO 1500 km', perigeeAlt: 1500, apogeeAlt: 1500, inc: 55, desc: '中高轨，远地点圆化' },
];

export const defaultEnv = (): EnvOptions => ({
  j2: true,
  j3j4: true,
  drag: true,
  srp: true,
  thirdBody: true,
  gravityGradient: true,
  magneticResidual: true,
  densityScale: 1,
  sensorNoise: true,
});

export function defaultMissionConfig(): MissionConfig {
  const t = TARGET_PRESETS[0];
  return {
    launcher: structuredClone(LAUNCHER_PRESETS[0]),
    satellite: structuredClone(SATELLITE_PRESETS[0]),
    siteId: 'wenchang',
    target: { name: t.name, perigeeAlt: t.perigeeAlt, apogeeAlt: t.apogeeAlt, inc: t.inc },
    launchEpochMs: Date.UTC(2026, 11, 20, 4, 0, 0),
    countdown: 30,
    kickDeg: null,
    env: defaultEnv(),
    seed: 20261218,
  };
}
