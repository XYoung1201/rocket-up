/**
 * 场区天气：在晴、多云、大风、降雨、雷暴之间按概率缓慢转换。只影响画面与声音，不参与飞行仿真。
 * 各分量 0..1，向目标值指数趋近，因此切换天气时云量先变、雨随后落下。
 */
export type Climate = 'sunny' | 'cloudy' | 'windy' | 'rain' | 'thunder';
export type ClimateMode = 'auto' | Climate;
export const CLIMATE_NAMES: Record<ClimateMode, string> = { auto: '自动变化', sunny: '晴', cloudy: '多云', windy: '大风', rain: '降雨', thunder: '雷暴' };

export interface Air {
  cloud: number;
  wind: number;
  rain: number;
  thunder: number;
}
const targets: Record<Climate, Air> = {
  sunny: { cloud: 0, wind: 0.12, rain: 0, thunder: 0 },
  cloudy: { cloud: 0.62, wind: 0.3, rain: 0, thunder: 0 },
  windy: { cloud: 0.26, wind: 0.95, rain: 0, thunder: 0 },
  rain: { cloud: 0.9, wind: 0.46, rain: 0.8, thunder: 0 },
  thunder: { cloud: 1, wind: 0.76, rain: 1, thunder: 1 },
};
/** 停留时长范围 s 与下一种天气的概率 */
const chain: Record<Climate, { stay: [number, number]; next: [Climate, number][] }> = {
  sunny: { stay: [150, 260], next: [['cloudy', 0.7], ['windy', 0.3]] },
  cloudy: { stay: [60, 100], next: [['sunny', 0.6], ['rain', 0.28], ['windy', 0.12]] },
  windy: { stay: [50, 90], next: [['sunny', 0.55], ['cloudy', 0.45]] },
  rain: { stay: [50, 90], next: [['cloudy', 0.68], ['thunder', 0.32]] },
  thunder: { stay: [40, 70], next: [['rain', 1]] },
};
const settle: Record<keyof Air, number> = { cloud: 9, wind: 6, rain: 7, thunder: 5 };

export class ClimateModel {
  kind: Climate = 'sunny';
  mode: ClimateMode = 'auto';
  readonly air: Air = { ...targets.sunny };
  private left: number;
  private strike = 3;

  constructor(private random: () => number = Math.random) {
    this.left = this.stay();
  }

  private stay() {
    const [a, b] = chain[this.kind].stay;
    return a + (b - a) * this.random();
  }

  choose(mode: ClimateMode) {
    this.mode = mode;
    if (mode !== 'auto') this.kind = mode;
    this.left = this.stay();
  }

  /** 推进 dt 秒真实时间。返回大于 0 的数表示此刻发生一次闪电及其强度。 */
  update(dt: number): number {
    const step = Math.min(Math.max(0, dt), 0.25);
    if (!step) return 0;
    if (this.mode === 'auto' && (this.left -= step) <= 0) {
      let u = this.random();
      const { next } = chain[this.kind];
      this.kind = (next.find(([, p]) => (u -= p) <= 0) ?? next[next.length - 1])[0];
      this.left = this.stay();
    }
    const goal = targets[this.kind];
    for (const k of Object.keys(settle) as (keyof Air)[]) this.air[k] += (goal[k] - this.air[k]) * (1 - Math.exp(-step / settle[k]));
    // 云层合拢之前不落雨。
    if (this.kind !== 'sunny') this.air.rain = Math.min(this.air.rain, Math.max(0, (this.air.cloud - 0.42) * 2.4));
    if (this.kind !== 'thunder' || this.air.thunder < 0.5) return 0;
    this.strike -= step;
    if (this.strike > 0) return 0;
    this.strike = 3 + 6 * this.random();
    return 0.65 + 0.35 * this.random();
  }
}
