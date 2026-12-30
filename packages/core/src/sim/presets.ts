import { LAUNCHER_PRESETS } from '../vehicle/launcher';
import { SATELLITE_PRESETS } from '../vehicle/spacecraft';
import type { MissionConfig, TargetConfig, EnvOptions } from './types';

export const TARGET_PRESETS: (TargetConfig & { id: string; desc: string })[] = [
  { id: 'leo400', name: 'LEO 400 km', perigeeAlt: 400, apogeeAlt: 400, inc: 41.5, desc: '近地圆轨道，直接入轨' },
  { id: 'leo200', name: 'LEO 200 km', perigeeAlt: 200, apogeeAlt: 200, inc: 42.0, desc: '极低轨道，大气阻力显著，轨道寿命短' },
  { id: 'leo250', name: 'LEO 250 km', perigeeAlt: 250, apogeeAlt: 250, inc: 42.0, desc: '低轨停泊轨道' },
  { id: 'leo340', name: 'LEO 340 km', perigeeAlt: 340, apogeeAlt: 340, inc: 41.6, desc: '载人飞船轨道，星下点经过东风着陆场' },
  { id: 'sso500', name: 'SSO 500 km', perigeeAlt: 500, apogeeAlt: 500, inc: 97.4, desc: '太阳同步遥感轨道' },
  { id: 'sso600', name: 'SSO 600 km', perigeeAlt: 600, apogeeAlt: 600, inc: 97.8, desc: '太阳同步，两次点火入轨' },
  { id: 'gto', name: 'GTO 200 × 35786 km', perigeeAlt: 200, apogeeAlt: 35786, inc: 28.5, desc: '地球同步转移轨道' },
  { id: 'meo', name: 'MEO 1500 km', perigeeAlt: 1500, apogeeAlt: 1500, inc: 55, desc: '中高轨，远地点圆化' },
  { id: 'meo2000', name: 'MEO 2000 km', perigeeAlt: 2000, apogeeAlt: 2000, inc: 55, desc: '中轨，远地点圆化' },
  { id: 'heo', name: 'HEO 600 × 39700 km', perigeeAlt: 600, apogeeAlt: 39700, inc: 63.4, desc: '闪电轨道，临界倾角冻结近地点' },
  { id: 'tli', name: '地月转移 TLI', perigeeAlt: 200, apogeeAlt: 384400, inc: 28.5, transfer: 'moon', desc: '200 km 停泊轨道滑行后 TLI 点火，约 4–5 天抵达月球' },
  { id: 'tmi', name: '火星转移 TMI', perigeeAlt: 200, apogeeAlt: 200, inc: 28.5, transfer: 'mars', vInfKmS: 2.95, desc: '近地点逃逸，C3 ≈ 8.7 km²/s²，霍曼窗口约每 26 个月一次' },
  { id: 'tve', name: '金星转移', perigeeAlt: 200, apogeeAlt: 200, inc: 28.5, transfer: 'venus', vInfKmS: 2.5, desc: '逆地球公转方向逃逸，C3 ≈ 6.3 km²/s²' },
  { id: 'tju', name: '木星转移', perigeeAlt: 200, apogeeAlt: 200, inc: 28.5, transfer: 'jupiter', vInfKmS: 8.79, desc: '高能逃逸，C3 ≈ 77 km²/s²，需要重型运载' },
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

/** 典型任务：一键配置运载器、载荷、发射场与目标轨道。 */
export const MISSION_PRESETS: { id: string; name: string; desc: string; launcherId: string; satelliteIndex: number; siteId: string; targetId: string }[] = [
  { id: 'leo-remote', name: '近地遥感', desc: 'RU-2 文昌 → LEO 400 km', launcherId: 'ru2', satelliteIndex: 0, siteId: 'wenchang', targetId: 'leo400' },
  { id: 'recovery', name: '芯一级回收', desc: 'RU-9R 文昌 → LEO 400 km，芯一级返场垂直着陆', launcherId: 'ru9r', satelliteIndex: 0, siteId: 'wenchang', targetId: 'leo400' },
  { id: 'sso-imaging', name: '太阳同步成像', desc: 'RU-2 太原 → SSO 600 km 两次点火', launcherId: 'ru2', satelliteIndex: 0, siteId: 'taiyuan', targetId: 'sso600' },
  { id: 'gto-comm', name: '同步转移通信', desc: 'RU-5H 西昌 → GTO', launcherId: 'ru5h', satelliteIndex: 0, siteId: 'xichang', targetId: 'gto' },
  { id: 'smallsat', name: '固体快响小卫星', desc: 'RU-1S 酒泉 → SSO 500 km', launcherId: 'ru1s', satelliteIndex: 1, siteId: 'jiuquan', targetId: 'sso500' },
  { id: 'equatorial', name: '赤道低倾角', desc: 'RU-2 库鲁 → LEO 400 km', launcherId: 'ru2', satelliteIndex: 0, siteId: 'kourou', targetId: 'leo400' },
  { id: 'molniya', name: '闪电轨道', desc: 'RU-5H 拜科努尔 → HEO 63.4°', launcherId: 'ru5h', satelliteIndex: 1, siteId: 'baikonur', targetId: 'heo' },
  { id: 'crew', name: '载人往返', desc: 'RU-2 文昌 → LEO 340 km，梦舟在轨后返回着陆场', launcherId: 'ru2', satelliteIndex: 2, siteId: 'wenchang', targetId: 'leo340' },
  { id: 'moonlanding', name: '载人登月', desc: 'RU-10 文昌 → TLI → 近月制动 → 揽月落月', launcherId: 'ru10', satelliteIndex: 3, siteId: 'wenchang', targetId: 'tli' },
  { id: 'lunar', name: '奔月', desc: 'RU-5H 文昌 → 停泊轨道 → TLI → 月球交会', launcherId: 'ru5h', satelliteIndex: 1, siteId: 'wenchang', targetId: 'tli' },
  { id: 'mars', name: '火星探测', desc: 'RU-5H 文昌 → 停泊轨道 → 近地点逃逸 C3 8.7', launcherId: 'ru5h', satelliteIndex: 1, siteId: 'wenchang', targetId: 'tmi' },
];
