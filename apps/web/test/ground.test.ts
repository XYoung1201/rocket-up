import { describe, expect, it } from 'vitest';
import { Euler, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { BODIES, type LandingBody } from '@rocket-up/core';
import { GRAIN, LunarGround } from '../src/scene/lunarGround';

/** 两数相差整数个周期时为 0 */
const off = (a: number, b: number) => Math.abs(a - b - Math.round(a - b));

describe.each(['moon', 'mars', 'mercury'] as LandingBody[])('%s 的近景颗粒', (body) => {
  const R = BODIES[body].radius;
  const ground = new LunarGround(body);
  const { grain, ripple } = (ground as any).uniforms;
  const camera = new PerspectiveCamera();
  const view = { center: new Vector3(3, -2, 5), turn: new Quaternion().setFromEuler(new Euler(0.4, 1.1, -0.3)) };
  /** 相机位于 lat、lon 上空时，地面上固定一点的各层噪声坐标与沙纹相位 */
  function look(lat: number, lon: number, at: { lat: number; lon: number }) {
    camera.position.set(Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)).multiplyScalar(R / 1000 + 0.012).applyQuaternion(view.turn).add(view.center);
    ground.update(view, camera, new Vector3(0, 1, 0), 0, 0, true);
    const { lat0, lon0 } = ground as any;
    const x = (at.lon - lon0) * R, y = (at.lat - lat0) * R;
    return {
      uv: GRAIN.map((k, i) => [grain.value[i].x + x * k, grain.value[i].y + y * k]).flat(),
      waves: [ripple.value.x + x * 2.3 + y * 0.7, ripple.value.y + x * 0.27 + y * 0.09].map((w) => w / (2 * Math.PI)),
    };
  }
  it('相机移动时仍贴在地面同一位置', () => {
    const at = { lat: 0.0943, lon: -0.70865 };
    const a = look(at.lat + 20 / R, at.lon - 31 / R, at);
    const b = look(at.lat - 47 / R, at.lon + 12 / R, at);
    a.uv.forEach((v, i) => expect(off(v, b.uv[i])).toBeLessThan(1e-3));
    a.waves.forEach((v, i) => expect(off(v, b.waves[i])).toBeLessThan(1e-3));
  });
  it('看得清颗粒的范围内坐标不为负', () => {
    const at = { lat: -0.2, lon: 2.4 };
    for (const [dx, dy] of [[170, 0], [0, 170], [120, 120]]) expect(Math.min(...look(at.lat + dy / R, at.lon + dx / R, at).uv)).toBeGreaterThan(0);
  });
});
