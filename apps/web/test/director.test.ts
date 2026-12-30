import { beforeAll, describe, expect, it, vi } from 'vitest';
import { LAUNCHER_PRESETS, MissionSim, canRecover, defaultMissionConfig, type Telemetry } from '@rocket-up/core';
import { Director } from '../src/ui/director';
import type { CamMode } from '../src/scene/camera';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
};
const camera = () => {
  const cuts: { t: number; mode: CamMode }[] = [];
  const v = { mode: 'pad' as CamMode, dragged: false, now: 0, cuts, can: () => true, cut: (m: CamMode) => ((v.mode = m), cuts.push({ t: v.now, mode: m })) };
  return v;
};

describe('自动导播', () => {
  let shots: { t: number; mode: CamMode }[] = [];
  let log: { t: number; tm: Telemetry }[] = [];
  beforeAll(() => {
    const cfg = defaultMissionConfig();
    cfg.launcher = structuredClone(LAUNCHER_PRESETS.find((l) => canRecover(l) && l.recovery)!);
    const plan = MissionSim.planAscent(cfg);
    cfg.kickDeg = plan.kickDeg;
    const sim = new MissionSim(cfg);
    sim.setRecoverySite(plan.recovery?.site ?? null);
    sim.command({ cmd: 'launch' });
    const cam = camera(), d = new Director(cam, memory());
    while (sim.t < 1000 && sim.phase !== 'FAILED') {
      sim.advance(0.5);
      const tm = sim.telemetry();
      cam.now = tm.t;
      d.update(tm, 0.5);
      log.push({ t: tm.t, tm });
    }
    shots = cam.cuts;
    if (process.env.SHOW) console.log(cfg.launcher.name, shots.map((s) => `${s.t.toFixed(0)}:${s.mode}`).join(' '));
  }, 120000);
  const at = (t: number) => shots.filter((s) => s.t <= t).at(-1)?.mode ?? 'pad';

  it('点火看发动机，起飞看全景，再跟随', () => {
    expect(at(-3)).toBe('engine');
    expect(at(5)).toBe('pad');
    expect(at(20)).toBe('chase');
  });
  it('抛罩时在跟随机位，芯一级着陆时在着陆场机位', () => {
    const i = log.findIndex((x) => x.tm.rocket && !x.tm.rocket.fairing);
    expect(at(log[i].t)).toBe('chase');
    const land = log.find((x) => x.tm.recovery?.landed)!;
    expect(at(land.t)).toBe('landing');
    expect(at(land.t + 15)).not.toBe('landing');
  });
  it('镜头不会频繁跳动', () => {
    for (let i = 1; i < shots.length; i++) expect(shots[i].t - shots[i - 1].t).toBeGreaterThanOrEqual(3);
    expect(shots.length).toBeLessThan(45);
  });
  it('手动调整视角后退出，记住用户的开关选择', () => {
    const tm = log[200].tm, mem = memory(), cam = camera(), d = new Director(cam, mem);
    d.onChange = vi.fn();
    cam.dragged = true;
    d.update(tm, 1);
    expect(d.on).toBe(false);
    expect(d.onChange).toHaveBeenCalledOnce();
    d.restore();
    expect(d.on).toBe(true);
    d.set(false, true);
    d.restore();
    expect(d.on).toBe(false);
    expect(new Director(cam, mem).on).toBe(false);
  });
});
