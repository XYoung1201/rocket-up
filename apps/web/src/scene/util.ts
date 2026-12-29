import * as THREE from 'three';
import type { Vec3, Quat } from '@rocket-up/core';

/** 场景单位：km。ECI(x, y, z) → 场景(x, z, −y)，即 ECI 的 z 轴朝上。浮动原点：所有位置减去焦点。 */
export const KM = 1 / 1000;

export function eciToScene(r: Vec3, origin: Vec3, out = new THREE.Vector3()) {
  return out.set((r[0] - origin[0]) * KM, (r[2] - origin[2]) * KM, -(r[1] - origin[1]) * KM);
}
export function eciDir(v: Vec3, out = new THREE.Vector3()) {
  return out.set(v[0], v[2], -v[1]);
}
const Q_M = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
/** 本体→ECI 四元数 → 场景四元数（模型局部轴 = 本体轴） */
export function bodyQuat(q: Quat, out = new THREE.Quaternion()) {
  out.set(q[0], q[1], q[2], q[3]);
  return out.premultiply(Q_M).normalize();
}

export function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void, srgb = true) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  // 这些纹理只生成一次，绘制过程中需要同步读回像素来添加涂层颗粒。
  draw(cv.getContext('2d', { willReadFrequently: true })!, w, h);
  const t = new THREE.CanvasTexture(cv);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function rand(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
