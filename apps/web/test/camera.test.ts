import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlightCamera, padVibration, type CamMode } from '../src/scene/camera';

function setup() {
  vi.stubGlobal('document', { getElementById: () => ({}) });
  vi.stubGlobal('innerHeight', 800);
  const canvas = Object.assign(new EventTarget(), { setPointerCapture: () => {} });
  const camera = new FlightCamera(canvas as unknown as HTMLCanvasElement);
  const send = (kind: string, x: number, y: number, id = 1, buttons = 1) =>
    canvas.dispatchEvent(Object.assign(new Event(kind), { pointerId: id, buttons, clientX: x, clientY: y }));
  return { camera, send };
}

describe('机位指针控制', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('地面振动延时到达，固体芯级在 T0 前没有点火冲击，余振自动消失', () => {
    const strength = (t: number, solid = false) => {
      const { x, y } = padVibration(t, 102.9, solid);
      return Math.hypot(x, y);
    };
    expect(strength(-2.8)).toBe(0);
    expect(strength(-2.48)).toBeGreaterThan(0);
    expect(strength(-2.48, true)).toBe(0);
    expect(strength(0.19, true)).toBe(0);
    expect(strength(0.4, true)).toBeGreaterThan(0);
    expect(strength(3)).toBeLessThan(0.0000005);
    for (let t = -3; t < 3; t += 0.017) expect(strength(t)).toBeLessThan(0.00195);
  });
  it('六个机位向右为正方位增量，左右等距拖回原角度，俯仰不变', () => {
    const { camera, send } = setup();
    const modes: CamMode[] = ['pad', 'chase', 'engine', 'wide', 'sat', 'orbit'];
    for (const mode of modes) {
      camera.setMode(mode);
      const az = camera.az,
        el = camera.el;
      send('pointerdown', 200, 240);
      send('pointermove', 270, 240);
      expect(camera.mode).toBe(mode);
      expect(camera.az - az).toBeCloseTo(0.35);
      expect(camera.el).toBe(el);
      send('pointermove', 130, 240);
      expect(camera.az - az).toBeCloseTo(-0.35);
      send('pointermove', 200, 290);
      expect(camera.el - el).toBeCloseTo(0.2);
      expect(camera.az).toBeCloseTo(az);
      send('pointerup', 200, 290);
    }
  });
  it('双指、右键调整构图与取消捕获不改变方位', () => {
    const { camera, send } = setup();
    const a = camera.az;
    send('pointerdown', 300, 200);
    send('pointerdown', 400, 200, 2);
    send('pointermove', 425, 200, 2);
    send('pointermove', 274, 200);
    send('pointercancel', 274, 200);
    send('lostpointercapture', 425, 200, 2);
    send('pointermove', 665, 200);
    send('pointermove', 632, 200, 2);
    expect(camera.az).toBe(a);
    send('pointerdown', 300, 200, 1, 2);
    send('pointermove', 350, 250, 1, 2);
    expect(camera.az).toBe(a);
  });
});
